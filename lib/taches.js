// Tâches et projets natifs de Rémy (taches-remy-v1).
//
// Tout vit dans `remy.db` :
//   - adaptateur `versMotion()` 100 % rétrocompatible avec dashboard, semaine,
//     rituel, conseil, carnet, site web et app iPhone ;
//   - mutations idempotentes et 100 % annulables (`appliquerActions`,
//     `annulerResultatTaches`, `appliquerPlace`, `annulerPlace`) ;
//   - surcharges locales (`surcharges_plan`) permettant aussi d'épingler ou
//     d'assigner un horaire nommé sur une tâche Motion avant la bascule.

import crypto from "node:crypto";
import { db, transaction } from "./db.js";
import * as carnet from "./carnet.js";
import { TZ } from "./activite.js";
import { resoudreIdHoraire, listerHorairesNommes } from "./horaires-remy.js";
import { creerRecurrence, supprimerRecurrence, materialiserRecurrences } from "./recurrentes-remy.js";

const MIN = 60_000;
const PRIORITES = ["ASAP", "HIGH", "MEDIUM", "LOW"];
const TYPES_ECHEANCE = {
  ferme: "ferme",
  hard: "ferme",
  souple: "souple",
  soft: "souple",
  aucune: "aucune",
  none: "aucune",
};

function cleNom(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function memeNom(a, b) {
  const x = cleNom(a);
  return Boolean(x) && x === cleNom(b);
}

function memeTache(annonce, reel) {
  const a = cleNom(annonce);
  const b = cleNom(reel);
  if (!a) return false;
  if (!b) return true;
  return a === b || a.includes(b) || b.includes(a);
}

function lireInstant(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  const s = String(v).trim();
  // Si seul un jour AAAA-MM-JJ est fourni comme échéance, viser 18:00 à Paris (ou UTC+1)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const ms = Date.parse(`${s}T17:00:00Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function lireDuree(d) {
  if (d === undefined) return { defini: false };
  if (d === null || d === "" || String(d).toUpperCase() === "NONE") {
    return { defini: true, dureeMin: null, rappel: 0 };
  }
  if (String(d).toUpperCase() === "REMINDER") {
    return { defini: true, dureeMin: null, rappel: 1 };
  }
  const n = typeof d === "number" ? d : Number.parseInt(String(d), 10);
  if (!Number.isFinite(n) || n <= 0) return { defini: true, dureeMin: null, rappel: 0 };
  return { defini: true, dureeMin: Math.max(5, Math.min(24 * 60, Math.round(n))), rappel: 0 };
}

function lireTypeEcheance(v, defaut = "souple") {
  if (!v || typeof v !== "string") return defaut;
  return TYPES_ECHEANCE[v.toLowerCase().trim()] || defaut;
}

function lireJourISO(v) {
  if (!v || typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v.trim());
  if (!m) return null;
  return Number.isNaN(Date.parse(`${m[1]}T12:00:00Z`)) ? null : m[1];
}

// --- Projets natifs Rémy ---------------------------------------------------------

export function listerProjetsRemy({ inclureArchives = false } = {}) {
  const d = db();
  return d
    .prepare(
      `SELECT * FROM projets WHERE supprime = 0 ${
        inclureArchives ? "" : "AND statut NOT IN ('archive', 'termine')"
      } ORDER BY cree_a`,
    )
    .all()
    .map((p) => ({
      id: p.id,
      nom: p.nom,
      statut: p.statut || "actif",
      couleur: p.couleur || null,
      horaire: p.horaire || null,
      origine: p.origine || "remy",
      importId: p.import_id || null,
      creeA: p.cree_a,
      majA: p.maj_a,
    }));
}

export function trouverOuCreerProjet(projetEntree, { origine = "remy", maintenant = Date.now() } = {}) {
  if (!projetEntree) return null;
  const d = db();
  if (typeof projetEntree === "string") {
    const s = projetEntree.trim().replace(/^motion:/, "");
    if (!s) return null;
    const parId = d.prepare("SELECT * FROM projets WHERE id = ? AND supprime = 0").get(s);
    if (parId) return parId.id;
    const tous = d.prepare("SELECT * FROM projets WHERE supprime = 0").all();
    const parNom = tous.find((p) => memeNom(p.nom, s));
    if (parNom) return parNom.id;
    const id = s.startsWith("remy-") ? s : `remy-proj-${crypto.randomUUID().slice(0, 8)}`;
    d.prepare(
      "INSERT INTO projets (id, nom, statut, origine, cree_a, maj_a, supprime) VALUES (?, ?, 'actif', ?, ?, ?, 0)",
    ).run(id, s.slice(0, 120), origine, maintenant, maintenant);
    return id;
  }
  if (typeof projetEntree === "object" && (projetEntree.id || projetEntree.name || projetEntree.nom)) {
    const idBrut = projetEntree.id ? String(projetEntree.id).replace(/^motion:/, "") : null;
    const nom = String(projetEntree.nom || projetEntree.name || idBrut || "Projet").trim().slice(0, 120);
    if (idBrut) {
      const ex = d.prepare("SELECT id FROM projets WHERE id = ?").get(idBrut);
      if (ex) {
        d.prepare("UPDATE projets SET nom = ?, supprime = 0, maj_a = ? WHERE id = ?").run(nom, maintenant, idBrut);
        return idBrut;
      }
      d.prepare(
        "INSERT INTO projets (id, nom, statut, couleur, horaire, origine, cree_a, maj_a, supprime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
      ).run(
        idBrut,
        nom,
        projetEntree.statut || "actif",
        projetEntree.couleur || null,
        projetEntree.horaire || null,
        origine,
        maintenant,
        maintenant,
      );
      return idBrut;
    }
    return trouverOuCreerProjet(nom, { origine, maintenant });
  }
  return null;
}

export function creerProjetRemy(nom, { id = null, statut = "actif", couleur = null, horaire = null, origine = "remy", maintenant = Date.now() } = {}) {
  const propre = String(nom || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!propre) throw Object.assign(new Error("Nom de projet vide"), { statut: 400 });
  const d = db();
  const existant = d.prepare("SELECT * FROM projets WHERE supprime = 0").all().find((p) => memeNom(p.nom, propre));
  if (existant) return { id: existant.id, nom: existant.nom, existait: true };
  const pid = id && /^[A-Za-z0-9:_.\-]{1,120}$/.test(id) ? id : `remy-${crypto.randomUUID()}`;
  d.prepare(
    "INSERT INTO projets (id, nom, statut, couleur, horaire, origine, cree_a, maj_a, supprime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
  ).run(pid, propre, statut, couleur, horaire, origine, maintenant, maintenant);
  return { id: pid, nom: propre, existait: false };
}

// --- Surcharges de placement (utilisées aussi sur les tâches Motion) --------------

export function lireSurchargesPlan() {
  const m = new Map();
  for (const r of db().prepare("SELECT * FROM surcharges_plan").all()) {
    m.set(r.tache_id, {
      epingleDebut: r.epingle_debut ?? null,
      epingleFin: r.epingle_fin ?? null,
      libreA: r.libre_a ?? null,
      horaire: r.horaire || null,
      echeanceType: r.echeance_type || null,
      heuresSup: r.heures_sup === null || r.heures_sup === undefined ? null : Boolean(r.heures_sup),
      dureeMin: r.duree_min ?? null,
      majA: r.maj_a,
    });
  }
  return m;
}

// --- Lecture des tâches natives --------------------------------------------------

export function lireTacheBrute(id) {
  return db().prepare("SELECT * FROM taches WHERE id = ? AND supprimee = 0").get(String(id || "")) || null;
}

export function listerTachesBrutes({ ouvertesSeulement = true, maintenant = Date.now(), tz = TZ } = {}) {
  try {
    materialiserRecurrences({ maintenant, tz });
  } catch (err) {
    console.warn("Matérialisation des récurrences ignorée :", err.message);
  }
  const d = db();
  return d
    .prepare(
      `SELECT * FROM taches WHERE supprimee = 0 ${
        ouvertesSeulement ? "AND etat = 'a_faire'" : ""
      } ORDER BY cree_a, rowid`,
    )
    .all();
}

export function compterTachesRemy() {
  return db().prepare("SELECT COUNT(*) AS n FROM taches WHERE supprimee = 0 AND etat = 'a_faire'").get().n;
}

/**
 * Convertit une ligne `taches` de SQLite (et son éventuel placement `cadence-moteur`)
 * au format Motion enrichi attendu par tout Rémy et par le contrat V2.
 */
export function versMotion(
  t,
  {
    placement = null,
    nonPlacee = null,
    explication = null,
    projetsMap = null,
    maintenant = Date.now(),
    declencheur = null,
    mouvement = null,
  } = {},
) {
  if (!t) return null;
  const projetNom = t.projet
    ? projetsMap?.get(t.projet)?.nom || t.projet_nom || t.projet
    : null;
  const deadlineType =
    t.echeance_type === "ferme" ? "HARD" : t.echeance_type === "aucune" ? "NONE" : "SOFT";

  const epingle =
    Number.isFinite(t.epingle_debut)
      ? {
          debut: t.epingle_debut,
          fin: Number.isFinite(t.epingle_fin) && t.epingle_fin > t.epingle_debut
            ? t.epingle_fin
            : t.epingle_debut + (t.duree_min || 30) * MIN,
        }
      : null;

  let scheduledStart = null;
  let scheduledEnd = null;
  let chunks = [];
  let schedulingIssue = false;
  let etatPlan = null;
  let margeMin = null;
  let dernierDepart = null;
  let enCours = false;
  let pourquoi = null;

  if (placement) {
    const morceaux = Array.isArray(placement.morceaux) && placement.morceaux.length
      ? placement.morceaux
      : [{ debut: placement.debut, fin: placement.fin }];
    chunks = morceaux.map((m) => ({
      debut: m.debut,
      fin: m.fin,
      scheduledStart: new Date(m.debut).toISOString(),
      scheduledEnd: new Date(m.fin).toISOString(),
    }));
    const pertinent = morceaux.find((m) => m.fin > maintenant) || morceaux[0];
    scheduledStart = new Date(pertinent.debut).toISOString();
    scheduledEnd = new Date(pertinent.fin).toISOString();
    enCours = Boolean(placement.enCours);
    etatPlan = placement.etat || (placement.tenue === false ? "casse" : "tient");
    margeMin = placement.margeMin ?? null;
    dernierDepart = placement.dernierDepart ?? null;
    schedulingIssue = etatPlan === "casse" || placement.tenue === false;

    const code = placement.raisons?.[0]?.code || placement.regle || (epingle ? "epinglee" : "rien");
    let texte = epingle && code === "epinglee"
      ? "Tu l'as placée ici."
      : placement.raison || "Placée au premier créneau libre.";
    const details = [...(Array.isArray(placement.details) ? placement.details : [])];
    const decalageMouvMin = mouvement?.avant ? Math.round(((pertinent.debut ?? 0) - (mouvement.avant.debut ?? 0)) / MIN) : 0;
    if (mouvement?.avant && declencheur && Math.abs(decalageMouvMin) >= 1) {
      const hAvant = new Intl.DateTimeFormat("fr-FR", {
        timeZone: TZ,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(mouvement.avant.debut));
      const noteMouv = `Déplacée de ${hAvant} : ${declencheur}`;
      details.unshift(texte);
      texte = noteMouv;
    }
    if (Array.isArray(placement.conflits) && placement.conflits.length) {
      for (const c of placement.conflits) {
        if (c?.texte && !details.includes(c.texte)) details.push(c.texte);
      }
    }
    pourquoi = {
      code,
      regle: placement.regle || code,
      texte,
      details: details.length ? details : explication?.lignes?.slice(1) || [],
    };
  } else if (nonPlacee) {
    schedulingIssue = nonPlacee.genre === "ne-rentre-pas" || nonPlacee.etat === "casse";
    etatPlan = nonPlacee.etat || (schedulingIssue ? "casse" : "tient");
    dernierDepart = nonPlacee.dernierDepart ?? null;
    const code = nonPlacee.raisons?.[0]?.code || nonPlacee.genre || "non-placee";
    pourquoi = {
      code,
      regle: nonPlacee.genre || code,
      texte: nonPlacee.raison || "Pas encore placée.",
      details: explication?.lignes?.slice(1) || [],
    };
  } else {
    etatPlan = t.echeance && t.echeance < maintenant ? "casse" : "tient";
    pourquoi = {
      code: epingle ? "epinglee" : t.rappel ? "rappel" : t.duree_min ? "attente-calcul" : "sans-duree",
      regle: epingle ? "epinglee" : "rien",
      texte: epingle
        ? "Tu l'as placée ici."
        : t.rappel
          ? "Rappel ponctuel sans créneau."
          : t.duree_min
            ? "En attente du prochain calcul du plan."
            : "Sans durée : ajoute une durée pour lui réserver un créneau.",
      details: [],
    };
    if (epingle) {
      scheduledStart = new Date(epingle.debut).toISOString();
      scheduledEnd = new Date(epingle.fin).toISOString();
      chunks = [{ debut: epingle.debut, fin: epingle.fin, scheduledStart, scheduledEnd }];
    }
  }

  return {
    id: String(t.id),
    name: t.titre,
    description: t.note || "",
    dueDate: Number.isFinite(t.echeance) ? new Date(t.echeance).toISOString() : null,
    deadlineType,
    echeanceType: t.echeance_type || "souple",
    startOn: t.pas_avant || null,
    libreA: t.libre_a ?? null,
    duration: t.rappel ? "REMINDER" : typeof t.duree_min === "number" ? t.duree_min : "NONE",
    priority: t.priorite || "MEDIUM",
    project: t.projet ? { id: String(t.projet), name: String(projetNom || t.projet) } : null,
    status: {
      name: t.etat === "faite" ? "Completed" : t.etat === "abandonnee" ? "Canceled" : "Todo",
      isResolvedStatus: t.etat !== "a_faire",
    },
    completed: t.etat === "faite",
    scheduledStart,
    scheduledEnd,
    chunks,
    epingle,
    enCours,
    etatPlan,
    margeMin,
    dernierDepart,
    horaire: t.horaire || null,
    heurePreferee: t.heure_preferee || null,
    heuresSup: t.heures_sup === null || t.heures_sup === undefined ? null : Boolean(t.heures_sup),
    morceauMin: t.morceau_min ?? null,
    recurrenceId: t.recurrence_id || null,
    schedulingIssue,
    pourquoi,
  };
}

/**
 * Convertit une tâche SQLite (avec les annotations du carnet : `etatsTaches`, `blocages`)
 * en `TacheEntree` pure pour `cadence-moteur`.
 */
export function versEntreeMoteur(t, { etats = null, liens = null, horairesListe = null, projetsMap = null } = {}) {
  const id = String(t.id);
  const e = etats?.get(id);
  const bloqueeParBrut = liens?.par?.get(id) || [];
  const bloqueePar = bloqueeParBrut.map((b) => {
    const estProj = carnet.estNoeud(b.id);
    return {
      id: estProj ? String(b.id).replace(/^motion:/, "") : String(b.id),
      nom: b.nom || String(b.id),
      type: estProj ? "projet" : "tache",
    };
  });

  const horaireResolu = resoudreIdHoraire(
    t.horaire || (t.projet && projetsMap?.get(t.projet)?.horaire) || null,
    horairesListe || undefined,
  );

  const entree = {
    id,
    titre: t.titre,
    duree: typeof t.duree_min === "number" && t.duree_min > 0 ? t.duree_min : null,
    rappel: Boolean(t.rappel),
    echeance: Number.isFinite(t.echeance) ? t.echeance : null,
    echeanceType: t.echeance_type || "souple",
    pasAvant: t.pas_avant || null,
    libreA: Number.isFinite(t.libre_a) ? t.libre_a : null,
    priorite: PRIORITES.includes(t.priorite) ? t.priorite : "MEDIUM",
    recurrente: t.recurrence_id || null,
    morceauMin: typeof t.morceau_min === "number" && t.morceau_min > 0 ? t.morceau_min : null,
    projetId: t.projet || null,
    projet: t.projet ? projetsMap?.get(t.projet)?.nom || t.projet : null,
    ...(bloqueePar.length ? { bloqueePar } : {}),
    ...(e?.bloquee ? { enAttente: e.raison || true } : {}),
    ...(horaireResolu ? { horaire: horaireResolu } : {}),
    ...(t.heure_preferee ? { heureIdeale: t.heure_preferee } : {}),
    ...(Number.isFinite(t.epingle_debut)
      ? {
          epingle: {
            debut: t.epingle_debut,
            ...(Number.isFinite(t.epingle_fin) && t.epingle_fin > t.epingle_debut ? { fin: t.epingle_fin } : {}),
          },
        }
      : {}),
    ...(e?.commenceeA ? { enCours: { depuis: e.commenceeA } } : {}),
    ...(t.heures_sup === 1 ? { deborde: true } : t.heures_sup === 0 ? { deborde: false } : {}),
  };
  return entree;
}

// --- Écriture idempotente & annulable (`creer | modifier | terminer | place`) -----

function snapshotLigne(t) {
  if (!t) return null;
  return {
    id: t.id,
    titre: t.titre,
    note: t.note,
    duree_min: t.duree_min,
    rappel: t.rappel,
    echeance: t.echeance,
    echeance_type: t.echeance_type,
    pas_avant: t.pas_avant,
    libre_a: t.libre_a,
    priorite: t.priorite,
    projet: t.projet,
    horaire: t.horaire,
    epingle_debut: t.epingle_debut,
    epingle_fin: t.epingle_fin,
    heure_preferee: t.heure_preferee,
    heures_sup: t.heures_sup,
    morceau_min: t.morceau_min,
    etat: t.etat,
    faite_a: t.faite_a,
    supprimee: t.supprimee,
  };
}

function restaurerLigne(d, snap, maintenant = Date.now()) {
  d.prepare(`
    UPDATE taches SET
      titre = ?, note = ?, duree_min = ?, rappel = ?, echeance = ?, echeance_type = ?,
      pas_avant = ?, libre_a = ?, priorite = ?, projet = ?, horaire = ?,
      epingle_debut = ?, epingle_fin = ?, heure_preferee = ?, heures_sup = ?, morceau_min = ?,
      etat = ?, faite_a = ?, supprimee = ?, maj_a = ?
    WHERE id = ?
  `).run(
    snap.titre,
    snap.note ?? null,
    snap.duree_min ?? null,
    snap.rappel ?? 0,
    snap.echeance ?? null,
    snap.echeance_type || "souple",
    snap.pas_avant ?? null,
    snap.libre_a ?? null,
    snap.priorite || "MEDIUM",
    snap.projet ?? null,
    snap.horaire ?? null,
    snap.epingle_debut ?? null,
    snap.epingle_fin ?? null,
    snap.heure_preferee ?? null,
    snap.heures_sup ?? null,
    snap.morceau_min ?? null,
    snap.etat || "a_faire",
    snap.faite_a ?? null,
    snap.supprimee ?? 0,
    maintenant,
    snap.id,
  );
}

/**
 * Applique une liste d'actions (`creer | modifier | terminer | place`) sur les tâches Rémy.
 * Compatible à 100 % avec `applyActions` de `motion.js` et la chaîne d'écriture `ecriture.js`.
 */
export function appliquerActions(actions, { origine = "remy", maintenant = Date.now(), placementsActuels = null } = {}) {
  const d = db();
  const horairesListe = listerHorairesNommes();
  const projetsMap = new Map(listerProjetsRemy({ inclureArchives: true }).map((p) => [p.id, p]));
  const ouvertes = listerTachesBrutes({ ouvertesSeulement: true, maintenant });
  const results = [];

  for (const a of (actions || []).slice(0, 20)) {
    try {
      if (a.type === "creer") {
        const nom = String(a.nom || a.titre || "").replace(/\s+/g, " ").trim().slice(0, 200);
        if (!nom) throw new Error("Nom manquant");

        // Si c'est une récurrence demandée à la création
        if (a.recurrence || a.rrule) {
          const dur = lireDuree(a.duree ?? 30);
          const horaire = resoudreIdHoraire(a.horaire, horairesListe) || a.horaire || null;
          const projet = trouverOuCreerProjet(a.projet, { origine, maintenant });
          const rec = creerRecurrence(
            {
              titre: nom,
              note: a.description || a.note || null,
              dureeMin: dur.dureeMin ?? 30,
              priorite: a.priorite,
              projet,
              horaire,
              rrule: a.recurrence || a.rrule,
              heurePreferee: a.heure_preferee ?? a.heurePreferee ?? null,
              pasAvant: lireJourISO(a.pas_avant ?? a.pasAvant),
            },
            { maintenant },
          );
          const premOcc = d
            .prepare("SELECT * FROM taches WHERE recurrence_id = ? AND supprimee = 0 ORDER BY occurrence ASC LIMIT 1")
            .get(rec.id);
          results.push({
            ok: true,
            systeme: "remy",
            type: "creer",
            nom,
            taskId: premOcc?.id || rec.id,
            recurrenceId: rec.id,
            espace: "Rémy",
            annulable: "supprimer_recurrence",
            apres: premOcc ? snapshotLigne(premOcc) : { recurrenceId: rec.id },
          });
          continue;
        }

        const jumelle = ouvertes.find((t) => memeNom(nom, t.titre));
        if (jumelle) {
          results.push({
            ok: true,
            systeme: "remy",
            type: "creer",
            nom,
            dejaLa: true,
            doublon: true,
            taskId: String(jumelle.id),
            note: `« ${jumelle.titre} » est déjà dans tes tâches`,
          });
          continue;
        }

        const id = a.id && /^[A-Za-z0-9:_.\-~]{1,120}$/.test(String(a.id)) && !d.prepare("SELECT id FROM taches WHERE id = ?").get(String(a.id))
          ? String(a.id)
          : `remy-${crypto.randomUUID()}`;
        const dur = lireDuree(a.duree !== undefined ? a.duree : 30);
        const prio = PRIORITES.includes(String(a.priorite || "").toUpperCase())
          ? String(a.priorite).toUpperCase()
          : "MEDIUM";
        const echeance = lireInstant(a.echeance);
        const echeanceType = lireTypeEcheance(a.echeance_type ?? a.echeanceType ?? a.deadlineType, "souple");
        const pasAvant = lireJourISO(a.pas_avant ?? a.pasAvant ?? a.startOn);
        const libreA = lireInstant(a.libre_a ?? a.libreA);
        const projet = trouverOuCreerProjet(a.projet, { origine, maintenant });
        const horaire = resoudreIdHoraire(a.horaire, horairesListe) || (typeof a.horaire === "string" && a.horaire.trim() ? a.horaire.trim() : null);
        const heurePreferee = typeof (a.heure_preferee ?? a.heurePreferee) === "string" && /^\d{2}:\d{2}$/.test((a.heure_preferee ?? a.heurePreferee).trim())
          ? (a.heure_preferee ?? a.heurePreferee).trim()
          : null;
        const heuresSup = typeof (a.heures_sup ?? a.heuresSup) === "boolean" ? ((a.heures_sup ?? a.heuresSup) ? 1 : 0) : null;
        const morceauBrut = a.morceau_min ?? a.morceauMin;
        const morceauMin =
          morceauBrut !== undefined && morceauBrut !== null && Number(morceauBrut) > 0
            ? Math.max(5, Math.round(Number(morceauBrut)))
            : null;

        d.prepare(`
          INSERT INTO taches
            (id, titre, note, duree_min, rappel, echeance, echeance_type, pas_avant, libre_a, priorite, projet, horaire, heure_preferee, heures_sup, morceau_min, etat, origine, cree_a, maj_a, supprimee)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'a_faire', ?, ?, ?, 0)
        `).run(
          id,
          nom,
          a.description || a.note ? String(a.description || a.note).slice(0, 2000) : null,
          dur.dureeMin,
          dur.rappel,
          echeance,
          echeanceType,
          pasAvant,
          libreA,
          prio,
          projet,
          horaire,
          heurePreferee,
          heuresSup,
          morceauMin,
          origine,
          maintenant,
          maintenant,
        );

        const creee = lireTacheBrute(id);
        ouvertes.push(creee);
        results.push({
          ok: true,
          systeme: "remy",
          type: "creer",
          nom,
          taskId: id,
          espace: "Rémy",
          annulable: "supprimer",
          apres: snapshotLigne(creee),
        });
      } else if (a.type === "modifier" || a.type === "terminer" || a.type === "supprimer") {
        if (!a.id) throw new Error("Identifiant de tâche manquant");
        const avant = d.prepare("SELECT * FROM taches WHERE id = ? AND supprimee = 0").get(String(a.id));
        if (!avant) throw new Error(`Cette tâche n'existe plus (${a.id})`);
        if (a.nom && !memeTache(a.nom, avant.titre)) {
          throw new Error(`La tâche visée s'appelle « ${avant.titre} », pas « ${a.nom} » — action refusée par sécurité`);
        }

        const snapAvant = snapshotLigne(avant);
        if (a.type === "supprimer") {
          d.prepare("UPDATE taches SET supprimee = 1, maj_a = ? WHERE id = ?").run(maintenant, avant.id);
          const apres = d.prepare("SELECT * FROM taches WHERE id = ?").get(avant.id);
          results.push({
            ok: true,
            systeme: "remy",
            type: "supprimer",
            nom: avant.titre,
            taskId: avant.id,
            annulable: "restaurer",
            avant: snapAvant,
            apres: snapshotLigne(apres),
          });
        } else if (a.type === "terminer") {
          d.prepare("UPDATE taches SET etat = 'faite', faite_a = ?, maj_a = ? WHERE id = ?").run(maintenant, maintenant, avant.id);
          const apres = d.prepare("SELECT * FROM taches WHERE id = ?").get(avant.id);
          const pAct = placementsActuels?.get?.(String(avant.id));
          results.push({
            ok: true,
            systeme: "remy",
            type: "terminer",
            nom: avant.titre,
            taskId: avant.id,
            projet: avant.projet ? projetsMap.get(avant.projet)?.nom || avant.projet : null,
            ...(pAct ? { creneau: { debut: new Date(pAct.debut).toISOString(), fin: new Date(pAct.fin).toISOString() } } : {}),
            annulable: "restaurer",
            avant: { ...snapAvant, duration: avant.duree_min, name: avant.titre },
            apres: snapshotLigne(apres),
          });
        } else {
          const titre = a.nouveau_nom ? String(a.nouveau_nom).replace(/\s+/g, " ").trim().slice(0, 200) : avant.titre;
          const note = a.description !== undefined || a.note !== undefined
            ? (a.description || a.note ? String(a.description || a.note).slice(0, 2000) : null)
            : avant.note;
          const dur = lireDuree(a.duree);
          const dureeMin = dur.defini ? dur.dureeMin : avant.duree_min;
          const rappel = dur.defini ? dur.rappel : avant.rappel;
          const echeance = "echeance" in a ? lireInstant(a.echeance) : avant.echeance;
          const echeanceType = "echeance_type" in a || "echeanceType" in a || "deadlineType" in a
            ? lireTypeEcheance(a.echeance_type ?? a.echeanceType ?? a.deadlineType, avant.echeance_type)
            : avant.echeance_type;
          const pasAvant = "pas_avant" in a || "pasAvant" in a || "startOn" in a
            ? lireJourISO(a.pas_avant ?? a.pasAvant ?? a.startOn)
            : avant.pas_avant;
          const libreA = "libre_a" in a || "libreA" in a ? lireInstant(a.libre_a ?? a.libreA) : avant.libre_a;
          const priorite = a.priorite && PRIORITES.includes(String(a.priorite).toUpperCase())
            ? String(a.priorite).toUpperCase()
            : avant.priorite;
          const projet = "projet" in a ? trouverOuCreerProjet(a.projet, { origine, maintenant }) : avant.projet;
          const horaire = "horaire" in a
            ? (a.horaire ? resoudreIdHoraire(a.horaire, horairesListe) || String(a.horaire).trim() : null)
            : avant.horaire;
          const heuresSup = "heures_sup" in a || "heuresSup" in a
            ? ((a.heures_sup ?? a.heuresSup) === null ? null : (a.heures_sup ?? a.heuresSup) ? 1 : 0)
            : avant.heures_sup;
          const morceauMin = "morceau_min" in a || "morceauMin" in a
            ? (a.morceau_min ?? a.morceauMin ? Number(a.morceau_min ?? a.morceauMin) : null)
            : avant.morceau_min;
          const etat = a.etat && ["a_faire", "faite", "abandonnee"].includes(a.etat) ? a.etat : avant.etat;

          d.prepare(`
            UPDATE taches SET
              titre = ?, note = ?, duree_min = ?, rappel = ?, echeance = ?, echeance_type = ?,
              pas_avant = ?, libre_a = ?, priorite = ?, projet = ?, horaire = ?,
              heures_sup = ?, morceau_min = ?, etat = ?, maj_a = ?
            WHERE id = ?
          `).run(
            titre,
            note,
            dureeMin,
            rappel,
            echeance,
            echeanceType,
            pasAvant,
            libreA,
            priorite,
            projet,
            horaire,
            heuresSup,
            morceauMin,
            etat,
            maintenant,
            avant.id,
          );
          const apres = d.prepare("SELECT * FROM taches WHERE id = ?").get(avant.id);
          results.push({
            ok: true,
            systeme: "remy",
            type: "modifier",
            nom: titre,
            taskId: avant.id,
            annulable: "restaurer",
            avant: snapAvant,
            apres: snapshotLigne(apres),
          });
        }
      } else if (a.type === "place") {
        const resPlace = appliquerPlaceDirect(d, a.id, a, { horairesListe, placementsActuels, maintenant });
        results.push(resPlace);
      } else if (a.type === "incuber") {
        const avant = a.id ? d.prepare("SELECT * FROM taches WHERE id = ? AND supprimee = 0").get(String(a.id)) : null;
        const titreIdee = String(a.titre || a.texte || a.nom || avant?.titre || "").replace(/\s+/g, " ").trim().slice(0, 240);
        if (!titreIdee) throw new Error("Titre d'idée manquant");

        const snapAvant = avant ? snapshotLigne(avant) : null;
        if (avant) {
          d.prepare("UPDATE taches SET supprimee = 1, maj_a = ? WHERE id = ?").run(maintenant, avant.id);
        }

        const cleIdee = carnet.cleTexte(titreIdee);
        const dejaIdee = d
          .prepare("SELECT * FROM incubateur WHERE supprime = 0 AND statut = 'en_sommeil'")
          .all()
          .find((x) => carnet.cleTexte(x.titre) === cleIdee);

        let ligneInc;
        let incubateurCree = false;
        if (dejaIdee) {
          ligneInc = dejaIdee;
        } else {
          const idIdee = a.idIdee && /^[A-Za-z0-9:_.\-]{1,120}$/.test(String(a.idIdee))
            ? String(a.idIdee)
            : `inc-${crypto.randomUUID()}`;
          const noteIdee = a.note || a.description || avant?.note
            ? String(a.note || a.description || avant?.note).trim().slice(0, 2000)
            : null;
          const domBrut = a.domaine || a.categorieVie || a.projet || avant?.horaire || (avant?.projet ? projetsMap.get(avant.projet)?.nom || avant.projet : null) || null;
          const domaineIdee = domBrut ? String(domBrut).replace(/\s+/g, " ").trim().slice(0, 60) : null;
          const origIdee = String(a.origine || "remy").replace(/\s+/g, " ").trim().slice(0, 40) || "remy";

          d.prepare(`
            INSERT INTO incubateur (id, titre, note, domaine, origine, statut, cree_a, maj_a, supprime)
            VALUES (?, ?, ?, ?, ?, 'en_sommeil', ?, ?, 0)
            ON CONFLICT(id) DO UPDATE SET
              titre = excluded.titre, note = excluded.note, domaine = excluded.domaine,
              statut = 'en_sommeil', supprime = 0, maj_a = excluded.maj_a
          `).run(idIdee, titreIdee, noteIdee, domaineIdee, origIdee, maintenant, maintenant);
          ligneInc = d.prepare("SELECT * FROM incubateur WHERE id = ?").get(idIdee);
          incubateurCree = true;
        }

        const item = {
          id: ligneInc.id,
          titre: ligneInc.titre,
          texte: ligneInc.titre,
          note: ligneInc.note || null,
          domaine: ligneInc.domaine || null,
          origine: ligneInc.origine || "remy",
          statut: ligneInc.statut || "en_sommeil",
          promuVers: ligneInc.promu_vers || null,
          creeA: ligneInc.cree_a,
          majA: ligneInc.maj_a,
        };
        const apres = avant ? d.prepare("SELECT * FROM taches WHERE id = ?").get(avant.id) : null;
        results.push({
          ok: true,
          systeme: "remy",
          type: "incuber",
          nom: item.titre,
          taskId: avant?.id || null,
          incubateurId: item.id,
          incubateurCree,
          item,
          annulable: "restaurer_incubation",
          avant: snapAvant,
          apres: apres ? snapshotLigne(apres) : null,
        });
      } else {
        throw new Error(`Action inconnue : ${a.type}`);
      }
    } catch (err) {
      results.push({
        ok: false,
        systeme: "remy",
        type: a?.type,
        nom: a?.nom || a?.nouveau_nom || a?.id || "?",
        erreur: err.message,
      });
    }
  }

  return results;
}

function resoudreEpingleEntree(patch, placementActuel, dureeActuelle, maintenant) {
  if (!("epingle" in patch)) return undefined;
  const ep = patch.epingle;
  if (ep === null || ep === false) return { debut: null, fin: null };
  if (ep === true) {
    const deb = placementActuel?.debut ?? Math.ceil(maintenant / (5 * MIN)) * (5 * MIN);
    const fin = placementActuel?.fin ?? deb + (dureeActuelle || 30) * MIN;
    return { debut: deb, fin };
  }
  if (typeof ep === "number" || typeof ep === "string") {
    const deb = lireInstant(ep);
    if (!deb) throw new Error("Heure d'épinglage illisible");
    return { debut: deb, fin: deb + (dureeActuelle || 30) * MIN };
  }
  if (typeof ep === "object") {
    const deb = lireInstant(ep.debut ?? ep.start);
    if (!deb) throw new Error("Début d'épinglage manquant ou illisible");
    const fin = lireInstant(ep.fin ?? ep.end) || deb + (dureeActuelle || 30) * MIN;
    if (fin <= deb) throw new Error("La fin de l'épingle doit être après son début");
    return { debut: deb, fin };
  }
  throw new Error("Format d'épingle invalide");
}

function resoudrePasMaintenantEntree(patch, placementActuel, maintenant) {
  if (!("pasMaintenant" in patch) && !("libreA" in patch)) return undefined;
  const v = "pasMaintenant" in patch ? patch.pasMaintenant : patch.libreA;
  if (v === null || v === false) return null;
  if (v === true) {
    // Repousse après le créneau en cours (ou au moins +60 min si non en cours)
    if (placementActuel && placementActuel.debut <= maintenant && placementActuel.fin > maintenant) {
      return placementActuel.fin + 15 * MIN;
    }
    if (placementActuel && placementActuel.debut > maintenant) {
      return placementActuel.fin;
    }
    return maintenant + 60 * MIN;
  }
  const ms = lireInstant(v);
  if (!ms) throw new Error("Heure « pas maintenant » illisible");
  return ms;
}

function appliquerPlaceDirect(d, idBrut, patch, { horairesListe, placementsActuels = null, maintenant = Date.now() }) {
  const id = String(idBrut || "").trim();
  if (!id) throw new Error("Identifiant de tâche manquant");
  const native = d.prepare("SELECT * FROM taches WHERE id = ? AND supprimee = 0").get(id);
  const pAct = placementsActuels?.get?.(id) || null;

  if (native) {
    const snapAvant = snapshotLigne(native);
    const ep = resoudreEpingleEntree(patch, pAct, native.duree_min, maintenant);
    const libre = resoudrePasMaintenantEntree(patch, pAct, maintenant);
    const horaire = "horaire" in patch
      ? (patch.horaire ? resoudreIdHoraire(patch.horaire, horairesListe) || String(patch.horaire).trim() : null)
      : native.horaire;
    const echeanceType = "echeanceType" in patch || "echeance_type" in patch
      ? lireTypeEcheance(patch.echeanceType ?? patch.echeance_type, native.echeance_type)
      : native.echeance_type;
    const heuresSup = "heuresSup" in patch || "heures_sup" in patch
      ? ((patch.heuresSup ?? patch.heures_sup) === null ? null : (patch.heuresSup ?? patch.heures_sup) ? 1 : 0)
      : native.heures_sup;
    const dureeMin = "dureeMin" in patch || "duree_min" in patch
      ? (patch.dureeMin ?? patch.duree_min ? Math.max(5, Math.round(Number(patch.dureeMin ?? patch.duree_min))) : null)
      : native.duree_min;

    const epDebut = ep !== undefined ? ep.debut : native.epingle_debut;
    let epFin = ep !== undefined ? ep.fin : native.epingle_fin;
    if (ep === undefined && epDebut && "dureeMin" in patch && dureeMin) {
      epFin = epDebut + dureeMin * MIN;
    }
    const libreFinal = libre !== undefined ? libre : native.libre_a;

    d.prepare(`
      UPDATE taches SET
        epingle_debut = ?, epingle_fin = ?, libre_a = ?, horaire = ?,
        echeance_type = ?, heures_sup = ?, duree_min = ?, maj_a = ?
      WHERE id = ?
    `).run(epDebut, epFin, libreFinal, horaire, echeanceType, heuresSup, dureeMin, maintenant, id);

    const apres = d.prepare("SELECT * FROM taches WHERE id = ?").get(id);
    return {
      ok: true,
      systeme: "remy",
      type: "place",
      nom: native.titre,
      taskId: id,
      annulable: "restaurer",
      avant: snapAvant,
      apres: snapshotLigne(apres),
    };
  }

  // Surcharge locale pour une tâche encore hébergée chez Motion (mode hybride / avant bascule)
  const avantSur = d.prepare("SELECT * FROM surcharges_plan WHERE tache_id = ?").get(id) || null;
  const dureeConnue = patch.dureeMin ?? avantSur?.duree_min ?? pAct?.duree ?? 30;
  const ep = resoudreEpingleEntree(patch, pAct, dureeConnue, maintenant);
  const libre = resoudrePasMaintenantEntree(patch, pAct, maintenant);
  const horaire = "horaire" in patch
    ? (patch.horaire ? resoudreIdHoraire(patch.horaire, horairesListe) || String(patch.horaire).trim() : null)
    : avantSur?.horaire ?? null;
  const echeanceType = "echeanceType" in patch || "echeance_type" in patch
    ? lireTypeEcheance(patch.echeanceType ?? patch.echeance_type, avantSur?.echeance_type || "souple")
    : avantSur?.echeance_type ?? null;
  const heuresSup = "heuresSup" in patch || "heures_sup" in patch
    ? ((patch.heuresSup ?? patch.heures_sup) === null ? null : (patch.heuresSup ?? patch.heures_sup) ? 1 : 0)
    : avantSur?.heures_sup ?? null;
  const dureeMin = "dureeMin" in patch || "duree_min" in patch
    ? (patch.dureeMin ?? patch.duree_min ? Math.max(5, Math.round(Number(patch.dureeMin ?? patch.duree_min))) : null)
    : avantSur?.duree_min ?? null;

  const epDebut = ep !== undefined ? ep.debut : avantSur?.epingle_debut ?? null;
  const epFin = ep !== undefined ? ep.fin : avantSur?.epingle_fin ?? null;
  const libreFinal = libre !== undefined ? libre : avantSur?.libre_a ?? null;

  d.prepare(`
    INSERT INTO surcharges_plan
      (tache_id, epingle_debut, epingle_fin, libre_a, horaire, echeance_type, heures_sup, duree_min, maj_a)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tache_id) DO UPDATE SET
      epingle_debut = excluded.epingle_debut,
      epingle_fin = excluded.epingle_fin,
      libre_a = excluded.libre_a,
      horaire = excluded.horaire,
      echeance_type = excluded.echeance_type,
      heures_sup = excluded.heures_sup,
      duree_min = excluded.duree_min,
      maj_a = excluded.maj_a
  `).run(id, epDebut, epFin, libreFinal, horaire, echeanceType, heuresSup, dureeMin, maintenant);

  const apresSur = d.prepare("SELECT * FROM surcharges_plan WHERE tache_id = ?").get(id);
  return {
    ok: true,
    systeme: "remy",
    type: "place",
    nom: pAct?.titre || id,
    taskId: id,
    annulable: "restaurer_surcharge",
    avantSurcharge: avantSur,
    apresSurcharge: apresSur,
  };
}

export function annulerResultatTaches(r, { maintenant = Date.now() } = {}) {
  if (!r?.ok) return { ok: true, nom: r?.nom, quoi: "rien à défaire" };
  const d = db();
  try {
    if (r.annulable === "supprimer" && r.taskId) {
      d.prepare("UPDATE taches SET supprimee = 1, maj_a = ? WHERE id = ?").run(maintenant, String(r.taskId));
      return { ok: true, nom: r.nom, quoi: "tâche supprimée" };
    }
    if (r.annulable === "supprimer_recurrence" && r.recurrenceId) {
      supprimerRecurrence(r.recurrenceId, { maintenant });
      return { ok: true, nom: r.nom, quoi: "série récurrente supprimée" };
    }
    if (r.annulable === "restaurer" && r.avant?.id) {
      if (r.apres) {
        const actuel = d.prepare("SELECT * FROM taches WHERE id = ?").get(r.avant.id);
        const champs = [
          "titre",
          "note",
          "duree_min",
          "rappel",
          "echeance",
          "echeance_type",
          "pas_avant",
          "libre_a",
          "priorite",
          "projet",
          "horaire",
          "epingle_debut",
          "epingle_fin",
          "etat",
          "supprimee",
        ];
        if (
          !actuel ||
          champs.some((c) => (actuel[c] ?? null) !== (r.apres[c] ?? null))
        ) {
          return {
            ok: false,
            conflit: true,
            nom: r.nom,
            erreur: "La tâche a été modifiée depuis : annulation refusée pour ne rien écraser.",
          };
        }
      }
      restaurerLigne(d, r.avant, maintenant);
      return { ok: true, nom: r.nom, quoi: "état précédent restauré" };
    }
    if (r.annulable === "restaurer_incubation") {
      if (r.avant?.id) {
        restaurerLigne(d, r.avant, maintenant);
      }
      if (r.incubateurId && r.incubateurCree !== false) {
        d.prepare("UPDATE incubateur SET supprime = 1, maj_a = ? WHERE id = ?").run(maintenant, String(r.incubateurId));
      }
      return { ok: true, nom: r.nom, quoi: "tâche restaurée et retirée de l'Incubateur" };
    }
    if (r.annulable === "restaurer_surcharge" && r.taskId) {
      if (!r.avantSurcharge) {
        d.prepare("DELETE FROM surcharges_plan WHERE tache_id = ?").run(String(r.taskId));
      } else {
        const s = r.avantSurcharge;
        d.prepare(`
          INSERT INTO surcharges_plan
            (tache_id, epingle_debut, epingle_fin, libre_a, horaire, echeance_type, heures_sup, duree_min, maj_a)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(tache_id) DO UPDATE SET
            epingle_debut = excluded.epingle_debut, epingle_fin = excluded.epingle_fin,
            libre_a = excluded.libre_a, horaire = excluded.horaire,
            echeance_type = excluded.echeance_type, heures_sup = excluded.heures_sup,
            duree_min = excluded.duree_min, maj_a = excluded.maj_a
        `).run(s.tache_id, s.epingle_debut, s.epingle_fin, s.libre_a, s.horaire, s.echeance_type, s.heures_sup, s.duree_min, maintenant);
      }
      return { ok: true, nom: r.nom, quoi: "placement précédent restauré" };
    }
    return { ok: false, nom: r.nom, erreur: "Rien pour restaurer cette action" };
  } catch (err) {
    return { ok: false, nom: r.nom, erreur: err.message };
  }
}

export function projetsPourOnglet({ tachesMotionForme = [], maintenant = Date.now() } = {}) {
  const projetsDb = listerProjetsRemy({ inclureArchives: false });
  const map = new Map();
  for (const p of projetsDb) {
    map.set(p.id, { id: p.id, nom: p.nom, statut: p.statut, couleur: p.couleur, horaire: p.horaire, taches: [] });
  }
  let sansProjet = 0;
  for (const t of tachesMotionForme) {
    if (t.completed || t.status?.isResolvedStatus) continue;
    const pid = t.project?.id;
    const pnom = t.project?.name;
    let p = pid ? map.get(String(pid)) : null;
    if (!p && pnom) {
      p = [...map.values()].find((x) => memeNom(x.nom, pnom));
      if (!p) {
        p = { id: String(pid || pnom), nom: String(pnom).slice(0, 80), statut: "actif", taches: [] };
        map.set(p.id, p);
      }
    }
    if (!p) {
      sansProjet++;
      continue;
    }
    p.taches.push({
      id: String(t.id),
      titre: String(t.name || "(sans nom)").slice(0, 200),
      echeance: t.dueDate ? Date.parse(t.dueDate) || null : null,
      duree: typeof t.duration === "number" ? t.duration : null,
      priorite: typeof t.priority === "string" ? t.priority.toUpperCase() : null,
      ...(Array.isArray(t.bloqueePar) && t.bloqueePar.length ? { bloqueePar: t.bloqueePar } : {}),
      ...(Array.isArray(t.debloque) && t.debloque.length ? { debloque: t.debloque } : {}),
      ...(t.projetBloque ? { projetBloque: t.projetBloque } : {}),
    });
  }
  const liste = [...map.values()].map((p) => {
    const datees = p.taches.filter((t) => t.echeance).sort((a, b) => a.echeance - b.echeance);
    const prochaine = datees[0] || p.taches[0] || null;
    return {
      id: p.id,
      nom: p.nom,
      statut: p.statut,
      couleur: p.couleur || null,
      horaire: p.horaire || null,
      taches: p.taches.length,
      enRetard: datees.filter((t) => t.echeance < maintenant - 3600_000).length,
      prochaine: prochaine ? { id: prochaine.id, titre: prochaine.titre, echeance: prochaine.echeance } : null,
      liste: [...datees, ...p.taches.filter((t) => !t.echeance)].slice(0, 40),
    };
  });
  liste.sort(
    (a, b) =>
      (a.prochaine?.echeance ?? Infinity) - (b.prochaine?.echeance ?? Infinity) ||
      b.taches - a.taches ||
      a.nom.localeCompare(b.nom, "fr"),
  );
  return { projets: liste.slice(0, 60), sansProjet, tronquee: false };
}
