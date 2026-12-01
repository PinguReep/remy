// Bascule réversible et 100 % lecture seule chez Motion et Google (taches-remy-v1, agenda-remy-v1).
//
// Invariants absolus :
//   1. ZÉRO écriture externe : uniquement des `GET` vers Motion et Google Calendar ;
//   2. Conservation des identifiants des tâches/projets Motion (`t.id`, `p.id`) :
//      états, dépendances, catégories, dossiers et priorités restent justes sans réécriture ;
//   3. Refus propre si la liste paginée est tronquée (zéro tâche perdue en silence) ;
//   4. Reprise idempotente par identifiant + `defaire` doux qui préserve toute tâche
//      ou tout rendez-vous modifié par Sam depuis l'import.

import crypto from "node:crypto";
import { db, transaction, lireJSON } from "./db.js";
import * as store from "./store.js";
import { motionEnabled, motionGetAll, horairesMotion } from "./motion.js";
import { googleConfigured, googleConnecte, listerEvenementsGoogleLectureSeule } from "./google.js";
import { compterTachesRemy } from "./taches.js";
import { compterEvenementsRemy } from "./agenda-remy.js";
import { sourceTachesActive, sourceAgendaActive, relireGoogleActif } from "./sources.js";
import { parserRrule, ajouterJoursISO } from "./recurrentes-remy.js";
import { recalculer } from "./plan.js";
import { TZ } from "./activite.js";

const JOUR_MS = 86_400_000;
const MAX_PAGES_BASCULE = 16;

const estFinieMotion = (t) =>
  !t || t.completed || t.status?.isResolvedStatus || t.status?.name === "Completed";

const ressembleARecurrenteMotion = (t) =>
  Boolean(t?.recurringTaskId || t?.isRecurring || t?.recurrence);

// ============================================================================
// 1. BASCULE MOTION → RÉMY (`GET/POST /api/bascule/motion`, `POST .../defaire`)
// ============================================================================

async function lireToutMotionLectureSeule({ maxPages = MAX_PAGES_BASCULE } = {}) {
  let brutes;
  try {
    brutes = await motionGetAll("/tasks", "tasks", maxPages);
  } catch (err) {
    throw Object.assign(
      new Error(`Lecture Motion incomplète ou interrompue (${err?.message || "erreur réseau"}) : reprise annulée pour ne perdre aucune tâche.`),
      { statut: 409 },
    );
  }
  const horaires = await horairesMotion().catch(() => null);
  const espacesIds = [...new Set(brutes.map((t) => t?.workspace?.id || t?.workspaceId).filter(Boolean))];
  const projetsMotion = [];
  for (const wsId of espacesIds.slice(0, 4)) {
    try {
      const ps = await motionGetAll(`/projects?workspaceId=${encodeURIComponent(wsId)}`, "projects", 3);
      projetsMotion.push(...ps);
    } catch {}
  }
  return { brutes, horaires, projetsMotion };
}

export async function apercuBasculeMotion() {
  const sourceActuelle = sourceTachesActive();
  const tachesDansRemy = compterTachesRemy();
  const dernierImport = db()
    .prepare("SELECT * FROM imports WHERE genre = 'motion' ORDER BY a DESC LIMIT 1")
    .get();

  if (!motionEnabled()) {
    return {
      connecte: false,
      sourceActuelle,
      tachesDansRemy,
      dernierImport: dernierImport
        ? { id: dernierImport.id, a: dernierImport.a, compte: dernierImport.compte, etat: dernierImport.etat }
        : null,
      message: "Motion n'est pas connecté sur cette tour.",
    };
  }

  const { brutes, horaires, projetsMotion } = await lireToutMotionLectureSeule();
  const ouvertes = [];
  let terminees = 0;
  const recurrentes = [];

  for (const t of brutes) {
    if (!t?.id) continue;
    if (estFinieMotion(t)) {
      terminees++;
      continue;
    }
    if (ressembleARecurrenteMotion(t)) {
      recurrentes.push({ id: String(t.id), titre: String(t.name || "(sans nom)").slice(0, 120) });
      continue;
    }
    ouvertes.push(t);
  }

  const projetsMap = new Map();
  for (const p of projetsMotion) {
    if (p?.id && p?.name && !p.status?.isResolvedStatus) {
      projetsMap.set(String(p.id), { id: String(p.id), nom: String(p.name).slice(0, 120) });
    }
  }
  for (const t of ouvertes) {
    const pid = t.project?.id || t.projectId;
    const pnom = t.project?.name;
    if (pid && pnom && !projetsMap.has(String(pid))) {
      projetsMap.set(String(pid), { id: String(pid), nom: String(pnom).slice(0, 120) });
    }
  }

  const d = db();
  const connuesIds = new Set(
    d.prepare("SELECT id FROM taches WHERE supprimee = 0").all().map((x) => String(x.id)),
  );
  const nouvelles = ouvertes.filter((t) => !connuesIds.has(String(t.id)));

  return {
    connecte: true,
    disponible: true,
    sourceActuelle,
    luA: Date.now(),
    tronquee: Boolean(brutes.tronquee),
    tachesOuvertes: ouvertes.length,
    tachesMotion: ouvertes.length,
    nouvelles: nouvelles.length,
    dejaDansRemy: ouvertes.length - nouvelles.length,
    tachesDansRemy,
    projets: [...projetsMap.values()],
    projetsCount: projetsMap.size,
    projetsMotion: projetsMap.size,
    horairesProposes: horaires || null,
    nonReprises: {
      terminees,
      recurrentesCount: recurrentes.length,
      recurrentes: recurrentes.slice(0, 20),
      tronquee: Boolean(brutes.tronquee),
    },
    dernierImport: dernierImport
      ? { id: dernierImport.id, a: dernierImport.a, compte: dernierImport.compte, etat: dernierImport.etat }
      : null,
  };
}

export async function reprendreDepuisMotion({
  idCommande = null,
  basculerSource = true,
  maxPages = MAX_PAGES_BASCULE,
  maintenant = Date.now(),
} = {}) {
  if (!motionEnabled()) {
    throw Object.assign(new Error("Motion n'est pas connecté."), { statut: 400 });
  }

  const d = db();
  if (idCommande) {
    const dejaCmd = d.prepare("SELECT * FROM imports WHERE id = ? AND genre = 'motion' AND etat = 'fait'").get(String(idCommande));
    if (dejaCmd) {
      if (basculerSource) await store.putReglages({ sourceTaches: "remy" });
      return {
        ok: true,
        rejoue: true,
        importId: dejaCmd.id,
        reprises: dejaCmd.compte,
        sourceTaches: sourceTachesActive(),
        ...(lireJSON(dejaCmd.details, {}) || {}),
      };
    }
  }

  const { brutes, projetsMotion } = await lireToutMotionLectureSeule({ maxPages });
  if (brutes.tronquee) {
    throw Object.assign(
      new Error("La liste Motion dépasse le plafond de pages : reprise annulée pour ne perdre aucune tâche."),
      { statut: 409 },
    );
  }

  const ouvertes = brutes.filter((t) => t?.id && !estFinieMotion(t) && !ressembleARecurrenteMotion(t));
  const importId = idCommande && /^[A-Za-z0-9:_.\-]{1,100}$/.test(String(idCommande))
    ? String(idCommande)
    : `imp-motion-${crypto.randomUUID()}`;

  const projetsMap = new Map();
  for (const p of projetsMotion) {
    if (p?.id && p?.name && !p.status?.isResolvedStatus) {
      projetsMap.set(String(p.id), String(p.name).slice(0, 120));
    }
  }
  for (const t of ouvertes) {
    const pid = t.project?.id || t.projectId;
    const pnom = t.project?.name;
    if (pid && pnom && !projetsMap.has(String(pid))) {
      projetsMap.set(String(pid), String(pnom).slice(0, 120));
    }
  }

  let reprises = 0;
  let dejaPresentes = 0;
  let projetsRepris = 0;

  transaction(() => {
    const selProj = d.prepare("SELECT id, supprime FROM projets WHERE id = ?");
    const insProj = d.prepare(
      "INSERT INTO projets (id, nom, statut, origine, import_id, cree_a, maj_a, supprime) VALUES (?, ?, 'actif', 'motion', ?, ?, ?, 0)",
    );
    const revProj = d.prepare(
      "UPDATE projets SET nom = ?, import_id = ?, cree_a = ?, maj_a = ?, supprime = 0 WHERE id = ?",
    );

    for (const [pid, pnom] of projetsMap.entries()) {
      const ex = selProj.get(pid);
      if (!ex) {
        insProj.run(pid, pnom, importId, maintenant, maintenant);
        projetsRepris++;
      } else if (ex.supprime) {
        revProj.run(pnom, importId, maintenant, maintenant, pid);
        projetsRepris++;
      }
    }

    const selTache = d.prepare("SELECT id, supprimee FROM taches WHERE id = ?");
    const insTache = d.prepare(`
      INSERT INTO taches
        (id, titre, note, duree_min, rappel, echeance, echeance_type, pas_avant, priorite, projet, etat, origine, import_id, cree_a, maj_a, supprimee)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'a_faire', 'motion', ?, ?, ?, 0)
    `);
    const revTache = d.prepare(`
      UPDATE taches SET
        titre = ?, note = ?, duree_min = ?, rappel = ?, echeance = ?, echeance_type = ?,
        pas_avant = ?, priorite = ?, projet = ?, etat = 'a_faire', origine = 'motion',
        import_id = ?, cree_a = ?, maj_a = ?, supprimee = 0
      WHERE id = ?
    `);

    for (const t of ouvertes) {
      const id = String(t.id);
      const ex = selTache.get(id);
      if (ex && !ex.supprimee) {
        dejaPresentes++;
        continue;
      }
      const titre = String(t.name || "(sans nom)").replace(/\s+/g, " ").trim().slice(0, 200);
      const note = t.description ? String(t.description).slice(0, 2000) : null;
      const rappel = String(t.duration || "").toUpperCase() === "REMINDER" ? 1 : 0;
      const dureeMin = typeof t.duration === "number" && t.duration > 0 ? Math.round(t.duration) : null;
      const echeance = t.dueDate && Number.isFinite(Date.parse(t.dueDate)) ? Date.parse(t.dueDate) : null;
      const dt = String(t.deadlineType || "").toUpperCase();
      const echeanceType = dt === "HARD" ? "ferme" : dt === "NONE" ? "aucune" : "souple";
      const pasAvant = typeof t.startOn === "string" && /^\d{4}-\d{2}-\d{2}/.test(t.startOn)
        ? t.startOn.slice(0, 10)
        : null;
      const prio = ["ASAP", "HIGH", "MEDIUM", "LOW"].includes(String(t.priority || "").toUpperCase())
        ? String(t.priority).toUpperCase()
        : "MEDIUM";
      const projet = t.project?.id || t.projectId ? String(t.project?.id || t.projectId) : null;

      if (!ex) {
        insTache.run(id, titre, note, dureeMin, rappel, echeance, echeanceType, pasAvant, prio, projet, importId, maintenant, maintenant);
      } else {
        revTache.run(titre, note, dureeMin, rappel, echeance, echeanceType, pasAvant, prio, projet, importId, maintenant, maintenant, id);
      }
      reprises++;
    }

    const details = { dejaPresentes, projetsRepris };
    d.prepare(
      "INSERT OR REPLACE INTO imports (id, genre, a, compte, details, etat, defait_a) VALUES (?, 'motion', ?, ?, ?, 'fait', NULL)",
    ).run(importId, maintenant, reprises, JSON.stringify(details));
  });

  if (basculerSource) {
    await store.putReglages({ sourceTaches: "remy" });
  }
  const plan = await recalculer("reprise depuis Motion", { maintenant });

  return {
    ok: true,
    importId,
    reprises,
    tachesImportees: reprises,
    dejaPresentes,
    dejaLa: dejaPresentes,
    projetsRepris,
    projetsImportes: projetsRepris,
    sourceTaches: sourceTachesActive(),
    calculeA: plan.calculeA,
  };
}

export async function defaireBasculeMotion({ importId = null, basculerSource = true, maintenant = Date.now() } = {}) {
  const d = db();
  const imp = importId
    ? d.prepare("SELECT * FROM imports WHERE id = ? AND genre = 'motion'").get(String(importId))
    : d.prepare("SELECT * FROM imports WHERE genre = 'motion' AND etat = 'fait' ORDER BY a DESC LIMIT 1").get();

  let retirees = 0;
  const gardees = [];

  if (imp && imp.etat === "fait") {
    transaction(() => {
      const lignes = d.prepare("SELECT * FROM taches WHERE import_id = ? AND supprimee = 0").all(imp.id);
      for (const l of lignes) {
        if (l.maj_a === l.cree_a && l.etat === "a_faire") {
          d.prepare("UPDATE taches SET supprimee = 1, maj_a = ? WHERE id = ?").run(maintenant, l.id);
          retirees++;
        } else {
          gardees.push({ id: l.id, titre: l.titre });
        }
      }
      d.prepare("UPDATE imports SET etat = 'defait', defait_a = ? WHERE id = ?").run(maintenant, imp.id);
    });
  }

  if (basculerSource) {
    await store.putReglages({ sourceTaches: "motion" });
  }

  return {
    ok: true,
    importId: imp?.id || null,
    retirees,
    gardees,
    sourceTaches: sourceTachesActive(),
  };
}

// ============================================================================
// 2. BASCULE GOOGLE CALENDAR → RÉMY (`GET/POST /api/bascule/google`, `/defaire`)
// ============================================================================

function extraireRruleGoogle(recurrenceArr, tz = TZ) {
  if (!Array.isArray(recurrenceArr) || !recurrenceArr.length) return null;
  const rruleLine = recurrenceArr.find((x) => typeof x === "string" && /^RRULE:/i.test(x.trim()));
  if (!rruleLine) return null;
  // Si Google porte aussi RDATE complexes, basculer sur la lecture en occurrences
  if (recurrenceArr.some((x) => typeof x === "string" && /^RDATE/i.test(x.trim()))) return null;
  const propre = rruleLine.trim().replace(/^RRULE:/i, "");
  return parserRrule(propre, tz) ? propre : null;
}

function extraireExdatesGoogle(recurrenceArr, tz = TZ) {
  if (!Array.isArray(recurrenceArr)) return [];
  const out = [];
  for (const l of recurrenceArr) {
    if (typeof l !== "string" || !/^EXDATE/i.test(l.trim())) continue;
    const val = l.split(":")[1] || "";
    for (const v of val.split(",")) {
      const m = /^(\d{4})(\d{2})(\d{2})/.exec(v.trim());
      if (m) out.push(`${m[1]}-${m[2]}-${m[3]}`);
    }
  }
  void tz;
  return out;
}

export async function apercuBasculeGoogle({ maintenant = Date.now() } = {}) {
  const configure = googleConfigured();
  const connecte = await googleConnecte().catch(() => false);
  const sourceActuelle = sourceAgendaActive();
  const relireGoogle = relireGoogleActif();
  const evenementsDansRemy = compterEvenementsRemy();
  const dernierImport = db()
    .prepare("SELECT * FROM imports WHERE genre = 'google' ORDER BY a DESC LIMIT 1")
    .get();

  if (!connecte) {
    return {
      configure,
      connecte: false,
      sourceActuelle,
      relireGoogle,
      evenementsDansRemy,
      dernierImport: dernierImport
        ? { id: dernierImport.id, a: dernierImport.a, compte: dernierImport.compte, etat: dernierImport.etat }
        : null,
      message: "Google Calendar n'est pas connecté.",
    };
  }

  const debutMs = maintenant - 7 * JOUR_MS;
  const finMs = maintenant + 365 * JOUR_MS;
  const { items, tronquee } = await listerEvenementsGoogleLectureSeule({ debutMs, finMs, singleEvents: false });

  let recurrentsGeres = 0;
  let recurrentsEnOccurrences = 0;
  for (const e of items) {
    if (Array.isArray(e.recurrence) && e.recurrence.length) {
      if (extraireRruleGoogle(e.recurrence, e.start?.timeZone || TZ)) recurrentsGeres++;
      else recurrentsEnOccurrences++;
    }
  }

  const connuesIds = new Set(
    db().prepare("SELECT id FROM evenements WHERE supprime = 0").all().map((x) => String(x.id)),
  );
  const nouveaux = items.filter((e) => !connuesIds.has(`google-${e.id}`));

  return {
    configure,
    connecte: true,
    disponible: true,
    sourceActuelle,
    relireGoogle,
    luA: Date.now(),
    tronquee,
    aVenirCount: items.length,
    evenementsGoogle: items.length,
    nouveauxCount: nouveaux.length,
    dejaDansRemyCount: items.length - nouveaux.length,
    recurrentsCount: recurrentsGeres + recurrentsEnOccurrences,
    recurrentsGeres,
    recurrentsEnOccurrences,
    evenementsDansRemy,
    dernierImport: dernierImport
      ? { id: dernierImport.id, a: dernierImport.a, compte: dernierImport.compte, etat: dernierImport.etat }
      : null,
  };
}

export async function reprendreDepuisGoogle({
  idCommande = null,
  relireGoogle = true,
  basculerSource = true,
  maintenant = Date.now(),
} = {}) {
  if (!(await googleConnecte())) {
    throw Object.assign(new Error("Google Calendar n'est pas connecté."), { statut: 400 });
  }

  const d = db();
  if (idCommande) {
    const dejaCmd = d.prepare("SELECT * FROM imports WHERE id = ? AND genre = 'google' AND etat = 'fait'").get(String(idCommande));
    if (dejaCmd) {
      if (basculerSource) await store.putReglages({ sourceAgenda: "remy", relireGoogle: Boolean(relireGoogle) });
      return {
        ok: true,
        rejoue: true,
        importId: dejaCmd.id,
        repris: dejaCmd.compte,
        sourceAgenda: sourceAgendaActive(),
      };
    }
  }

  const debutMs = maintenant - 7 * JOUR_MS;
  const finMs = maintenant + 365 * JOUR_MS;
  const { items: maitres, tronquee } = await listerEvenementsGoogleLectureSeule({ debutMs, finMs, singleEvents: false });
  if (tronquee) {
    throw Object.assign(
      new Error("L'agenda Google dépasse le plafond de pages : reprise annulée pour ne rien perdre."),
      { statut: 409 },
    );
  }

  // Identifier les séries récurrentes hors sous-ensemble pour récupérer leurs occurrences déroulées
  const idsHorsSousEnsemble = new Set();
  for (const e of maitres) {
    if (Array.isArray(e.recurrence) && e.recurrence.length && !extraireRruleGoogle(e.recurrence, e.start?.timeZone || TZ)) {
      idsHorsSousEnsemble.add(String(e.id));
    }
  }

  let occurrencesSecours = [];
  if (idsHorsSousEnsemble.size > 0) {
    const deroules = await listerEvenementsGoogleLectureSeule({ debutMs, finMs, singleEvents: true });
    occurrencesSecours = (deroules.items || []).filter((x) => x.recurringEventId && idsHorsSousEnsemble.has(String(x.recurringEventId)));
  }

  const aImporter = [
    ...maitres.filter((e) => !idsHorsSousEnsemble.has(String(e.id))),
    ...occurrencesSecours,
  ];

  const importId = idCommande && /^[A-Za-z0-9:_.\-]{1,100}$/.test(String(idCommande))
    ? String(idCommande)
    : `imp-google-${crypto.randomUUID()}`;

  let repris = 0;
  let dejaPresents = 0;

  transaction(() => {
    const selEv = d.prepare("SELECT id, supprime FROM evenements WHERE id = ?");
    const insEv = d.prepare(`
      INSERT INTO evenements
        (id, titre, note, lieu, debut, fin, journee, jour_debut, jour_fin, tz, occupe, avec, rappels, recurrence, exceptions, origine, import_id, cree_a, maj_a, supprime)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'google', ?, ?, ?, 0)
    `);
    const revEv = d.prepare(`
      UPDATE evenements SET
        titre = ?, note = ?, lieu = ?, debut = ?, fin = ?, journee = ?,
        jour_debut = ?, jour_fin = ?, tz = ?, occupe = ?, avec = ?, rappels = ?,
        recurrence = ?, exceptions = ?, origine = 'google', import_id = ?, cree_a = ?, maj_a = ?, supprime = 0
      WHERE id = ?
    `);

    for (const e of aImporter) {
      if (!e?.id) continue;
      const id = `google-${e.id}`;
      const ex = selEv.get(id);
      if (ex && !ex.supprime) {
        dejaPresents++;
        continue;
      }

      const journee = Boolean(e.start?.date && !e.start?.dateTime) ? 1 : 0;
      const debut = journee ? null : Date.parse(e.start?.dateTime || "");
      const fin = journee ? null : Date.parse(e.end?.dateTime || "");
      if (!journee && !Number.isFinite(debut)) continue;

      const jour_debut = journee ? e.start.date : null;
      const jour_fin = journee ? e.end?.date || ajouterJoursISO(e.start.date, 1) : null;
      const tz = e.start?.timeZone || TZ;
      const occupe = e.transparency === "transparent" ? 0 : journee ? 0 : 1;
      const avec = Array.isArray(e.attendees)
        ? e.attendees
            .filter((a) => a && !a.self && !a.resource)
            .map((a) => String(a.displayName || a.email || "").slice(0, 80))
            .filter(Boolean)
        : [];
      const rappels = Array.isArray(e.reminders?.overrides)
        ? e.reminders.overrides
            .filter((r) => Number.isFinite(r?.minutes))
            .map((r) => ({ minutes: Math.round(r.minutes) }))
        : journee
          ? []
          : [{ minutes: 10 }];
      const recurrence = extraireRruleGoogle(e.recurrence, tz);
      const exdates = recurrence ? extraireExdatesGoogle(e.recurrence, tz) : [];
      const exceptions = exdates.length ? JSON.stringify({ exdates, surcharges: {} }) : null;
      const titre = String(e.summary || "(sans titre)").replace(/\s+/g, " ").trim().slice(0, 200);
      const note = e.description ? String(e.description).slice(0, 2000) : null;
      const lieu = e.location ? String(e.location).slice(0, 300) : null;

      if (!ex) {
        insEv.run(
          id, titre, note, lieu,
          journee ? null : debut,
          journee ? null : Number.isFinite(fin) && fin > debut ? fin : debut + 3600_000,
          journee, jour_debut, jour_fin, tz, occupe,
          JSON.stringify(avec), JSON.stringify(rappels),
          recurrence, exceptions, importId, maintenant, maintenant,
        );
      } else {
        revEv.run(
          titre, note, lieu,
          journee ? null : debut,
          journee ? null : Number.isFinite(fin) && fin > debut ? fin : debut + 3600_000,
          journee, jour_debut, jour_fin, tz, occupe,
          JSON.stringify(avec), JSON.stringify(rappels),
          recurrence, exceptions, importId, maintenant, maintenant, id,
        );
      }
      repris++;
    }

    const details = { dejaPresents, enOccurrencesCount: occurrencesSecours.length };
    d.prepare(
      "INSERT OR REPLACE INTO imports (id, genre, a, compte, details, etat, defait_a) VALUES (?, 'google', ?, ?, ?, 'fait', NULL)",
    ).run(importId, maintenant, repris, JSON.stringify(details));
  });

  if (basculerSource) {
    await store.putReglages({ sourceAgenda: "remy", relireGoogle: Boolean(relireGoogle) });
  }
  const plan = await recalculer("reprise depuis Google", { maintenant });

  return {
    ok: true,
    importId,
    repris,
    evenementsImportes: repris,
    dejaPresents,
    dejaLa: dejaPresents,
    enOccurrencesCount: occurrencesSecours.length,
    sourceAgenda: sourceAgendaActive(),
    relireGoogle: relireGoogleActif(),
    calculeA: plan.calculeA,
  };
}

export async function defaireBasculeGoogle({ importId = null, basculerSource = true, maintenant = Date.now() } = {}) {
  const d = db();
  const imp = importId
    ? d.prepare("SELECT * FROM imports WHERE id = ? AND genre = 'google'").get(String(importId))
    : d.prepare("SELECT * FROM imports WHERE genre = 'google' AND etat = 'fait' ORDER BY a DESC LIMIT 1").get();

  let retires = 0;
  const gardes = [];

  if (imp && imp.etat === "fait") {
    transaction(() => {
      const lignes = d.prepare("SELECT * FROM evenements WHERE import_id = ? AND supprime = 0").all(imp.id);
      for (const l of lignes) {
        if (l.maj_a === l.cree_a) {
          d.prepare("UPDATE evenements SET supprime = 1, maj_a = ? WHERE id = ?").run(maintenant, l.id);
          retires++;
        } else {
          gardes.push({ id: l.id, titre: l.titre });
        }
      }
      d.prepare("UPDATE imports SET etat = 'defait', defait_a = ? WHERE id = ?").run(maintenant, imp.id);
    });
  }

  if (basculerSource) {
    await store.putReglages({ sourceAgenda: "google" });
  }

  return {
    ok: true,
    importId: imp?.id || null,
    retires,
    gardes,
    sourceAgenda: sourceAgendaActive(),
  };
}
