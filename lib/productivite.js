// Briques OS de productivité de Rémy :
//   - Focus & Premier domino 5 min (`sessions_focus` + calibration estimé vs réel) ;
//   - Incubateur d'idées & projets en sommeil (`incubateur`, hors planning) ;
//   - Listes & articles rapides multi-saisie (`listes_articles`, zéro créneau agenda) ;
//   - Niveaux d'autonomie appris par famille d'actions (`autonomie_regles`, 0|1|2).

import crypto from "node:crypto";
import fs from "node:fs";
import { db, transaction, lireJSON, cheminBase } from "./db.js";
import * as carnet from "./carnet.js";
import { lireTacheBrute, appliquerActions, creerProjetRemy } from "./taches.js";
import { tachesConnues } from "./motion.js";
import { TZ } from "./activite.js";
import { jourLocalDe } from "./recurrentes-remy.js";

const MIN = 60_000;

function nettoyerTexte(v, max = 300) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

// ============================================================================
// 1. FOCUS & PREMIER DOMINO 5 MIN + CALIBRATION DES DURÉES
// ============================================================================

function ligneVersFocus(s, maintenant = Date.now()) {
  if (!s) return null;
  const active = s.fin_a === null || s.fin_a === undefined;
  const resteMs = active ? s.fin_prevue_a - maintenant : 0;
  return {
    id: s.id,
    tacheId: s.tache_id || null,
    tacheTitre: s.tache_titre || null,
    projet: s.projet || null,
    horaire: s.horaire || null,
    mode: s.mode || "focus",
    prevuMin: s.prevu_min,
    estimeTacheMin: s.estime_tache_min ?? null,
    debutA: s.debut_a,
    finPrevueA: s.fin_prevue_a,
    finA: s.fin_a ?? null,
    reelMin: s.reel_min ?? null,
    prolongationsMin: s.prolongations_min || 0,
    accomplie: s.accomplie === null || s.accomplie === undefined ? null : Boolean(s.accomplie),
    active,
    resteSec: active ? Math.max(0, Math.round(resteMs / 1000)) : 0,
    depasseSec: active && resteMs < 0 ? Math.round(Math.abs(resteMs) / 1000) : 0,
  };
}

export function focusActif({ maintenant = Date.now() } = {}) {
  const s = db()
    .prepare("SELECT * FROM sessions_focus WHERE fin_a IS NULL ORDER BY debut_a DESC LIMIT 1")
    .get();
  return s ? ligneVersFocus(s, maintenant) : null;
}

function infosTachePourFocus(tacheId) {
  if (!tacheId) return { titre: null, projet: null, horaire: null, estimeMin: null };
  const native = lireTacheBrute(tacheId);
  if (native) {
    return {
      titre: native.titre,
      projet: native.projet || null,
      horaire: native.horaire || null,
      estimeMin: typeof native.duree_min === "number" ? native.duree_min : null,
    };
  }
  const connue = (tachesConnues() || []).find((t) => String(t.id) === String(tacheId));
  if (connue) {
    return {
      titre: connue.name || null,
      projet: connue.project?.name || connue.project?.id || null,
      horaire: connue.horaire || null,
      estimeMin: typeof connue.duration === "number" ? connue.duration : null,
    };
  }
  return { titre: null, projet: null, horaire: null, estimeMin: null };
}

export function demarrerFocus(corps = {}, { maintenant = Date.now() } = {}) {
  const mode = corps.mode === "domino5" ? "domino5" : "focus";
  const tacheId = corps.tacheId ? String(corps.tacheId).trim().slice(0, 160) : null;
  const infos = infosTachePourFocus(tacheId);
  const titre = nettoyerTexte(corps.tacheTitre || corps.titre || infos.titre || (mode === "domino5" ? "Premier domino (5 min)" : "Session Focus"), 200);
  const minutesDemandees = Number(corps.minutes);
  const prevuMin = Number.isFinite(minutesDemandees) && minutesDemandees >= 1 && minutesDemandees <= 480
    ? Math.round(minutesDemandees)
    : mode === "domino5"
      ? 5
      : infos.estimeMin || 25;

  const id = `focus-${crypto.randomUUID()}`;
  const finPrevueA = maintenant + prevuMin * MIN;
  const d = db();

  transaction(() => {
    // Clore proprement une éventuelle session restée active
    const ancienne = d.prepare("SELECT * FROM sessions_focus WHERE fin_a IS NULL").all();
    for (const a of ancienne) {
      const reel = Math.max(0.5, Math.round(((maintenant - a.debut_a) / MIN) * 10) / 10);
      d.prepare("UPDATE sessions_focus SET fin_a = ?, reel_min = ?, accomplie = 0, maj_a = ? WHERE id = ?").run(
        maintenant,
        reel,
        maintenant,
        a.id,
      );
    }

    d.prepare(`
      INSERT INTO sessions_focus
        (id, tache_id, tache_titre, projet, horaire, mode, prevu_min, estime_tache_min, debut_a, fin_prevue_a, prolongations_min, cree_a, maj_a)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      id,
      tacheId,
      titre,
      corps.projet || infos.projet || null,
      corps.horaire || infos.horaire || null,
      mode,
      prevuMin,
      infos.estimeMin ?? null,
      maintenant,
      finPrevueA,
      maintenant,
      maintenant,
    );

    if (tacheId && /^[A-Za-z0-9:_.\-]{1,160}$/.test(tacheId)) {
      try {
        carnet.marquerTache(tacheId, { commencee: maintenant });
      } catch {}
    }
  });

  return { ok: true, session: focusActif({ maintenant }) };
}

export function prolongerFocus(corps = {}, { maintenant = Date.now() } = {}) {
  const d = db();
  const s = d.prepare("SELECT * FROM sessions_focus WHERE fin_a IS NULL ORDER BY debut_a DESC LIMIT 1").get();
  if (!s) throw Object.assign(new Error("Aucune session Focus en cours à prolonger."), { statut: 404 });
  const ajoutMin = Math.max(1, Math.min(180, Math.round(Number(corps.minutes) || 15)));
  const baseFin = Math.max(s.fin_prevue_a, maintenant);
  const nouvelleFin = baseFin + ajoutMin * MIN;
  d.prepare(
    "UPDATE sessions_focus SET prevu_min = prevu_min + ?, fin_prevue_a = ?, prolongations_min = prolongations_min + ?, maj_a = ? WHERE id = ?",
  ).run(ajoutMin, nouvelleFin, ajoutMin, maintenant, s.id);
  const maj = d.prepare("SELECT * FROM sessions_focus WHERE id = ?").get(s.id);
  return { ok: true, session: ligneVersFocus(maj, maintenant) };
}

export function terminerFocus(corps = {}, { maintenant = Date.now() } = {}) {
  const d = db();
  const cible = corps.id
    ? d.prepare("SELECT * FROM sessions_focus WHERE id = ?").get(String(corps.id))
    : d.prepare("SELECT * FROM sessions_focus WHERE fin_a IS NULL ORDER BY debut_a DESC LIMIT 1").get();
  if (!cible) throw Object.assign(new Error("Aucune session Focus active à terminer."), { statut: 404 });

  const accomplie = corps.accomplie !== false;
  const reelFourni = Number(corps.reelMin);
  const reelMin = Number.isFinite(reelFourni) && reelFourni > 0
    ? Math.round(reelFourni * 10) / 10
    : Math.max(0.5, Math.round(((maintenant - cible.debut_a) / MIN) * 10) / 10);

  transaction(() => {
    d.prepare(
      "UPDATE sessions_focus SET fin_a = ?, reel_min = ?, accomplie = ?, maj_a = ? WHERE id = ?",
    ).run(maintenant, reelMin, accomplie ? 1 : 0, maintenant, cible.id);

    if (cible.tache_id && /^[A-Za-z0-9:_.\-]{1,160}$/.test(cible.tache_id)) {
      try {
        carnet.marquerTache(cible.tache_id, { commencee: false });
      } catch {}
    }
  });

  const finie = d.prepare("SELECT * FROM sessions_focus WHERE id = ?").get(cible.id);
  return {
    ok: true,
    session: ligneVersFocus(finie, maintenant),
    statsCalibration: statsCalibration(),
  };
}

export function statsCalibration() {
  const d = db();
  const lignes = d
    .prepare("SELECT * FROM sessions_focus WHERE fin_a IS NOT NULL ORDER BY fin_a DESC LIMIT 200")
    .all();

  let domino5Count = 0;
  let focusCount = 0;
  let sommeEstime = 0;
  let sommeReel = 0;
  const parProjet = {};
  const parHoraire = {};

  for (const s of lignes) {
    if (s.mode === "domino5") domino5Count++;
    else focusCount++;

    // La calibration prévue vs réelle porte sur les tâches accomplies avec une estimation connue
    const refEstime = s.estime_tache_min || (s.mode === "focus" ? s.prevu_min : null);
    if (!s.accomplie || !refEstime || !s.reel_min || s.mode === "domino5") continue;

    sommeEstime += refEstime;
    sommeReel += s.reel_min;

    if (s.projet) {
      const p = parProjet[s.projet] || { sessions: 0, estimeMin: 0, reelMin: 0, ratio: 1 };
      p.sessions++;
      p.estimeMin += refEstime;
      p.reelMin = Math.round((p.reelMin + s.reel_min) * 10) / 10;
      p.ratio = Math.round((p.reelMin / p.estimeMin) * 100) / 100;
      parProjet[s.projet] = p;
    }
    if (s.horaire) {
      const h = parHoraire[s.horaire] || { sessions: 0, estimeMin: 0, reelMin: 0, ratio: 1 };
      h.sessions++;
      h.estimeMin += refEstime;
      h.reelMin = Math.round((h.reelMin + s.reel_min) * 10) / 10;
      h.ratio = Math.round((h.reelMin / h.estimeMin) * 100) / 100;
      parHoraire[s.horaire] = h;
    }
  }

  const ratioGlobal = sommeEstime > 0 ? Math.round((sommeReel / sommeEstime) * 100) / 100 : null;
  return {
    totalSessions: lignes.length,
    domino5Count,
    focusCount,
    ratioGlobal,
    parProjet,
    parHoraire,
  };
}

// ============================================================================
// 2. INCUBATEUR (idées en maturation & projets en sommeil hors planning)
// ============================================================================

function ligneVersIncubateur(r) {
  return {
    id: r.id,
    titre: r.titre,
    texte: r.titre,
    note: r.note || null,
    domaine: r.domaine || null,
    origine: r.origine || "remy",
    statut: r.statut || "en_sommeil",
    promuVers: r.promu_vers || null,
    creeA: r.cree_a,
    majA: r.maj_a,
  };
}

export function listerIncubateur({ inclurePromus = false } = {}) {
  const d = db();
  const lignes = d
    .prepare(
      `SELECT * FROM incubateur WHERE supprime = 0 ${
        inclurePromus ? "" : "AND statut = 'en_sommeil'"
      } ORDER BY cree_a DESC`,
    )
    .all();
  return lignes.map(ligneVersIncubateur);
}

export function ajouterIncubateur(corps = {}, { maintenant = Date.now() } = {}) {
  const titre = nettoyerTexte(corps.titre || corps.texte || corps.nom, 240);
  if (!titre) throw Object.assign(new Error("Titre d'idée manquant"), { statut: 400 });

  const d = db();
  const cle = carnet.cleTexte(titre);
  const deja = d
    .prepare("SELECT * FROM incubateur WHERE supprime = 0 AND statut = 'en_sommeil'")
    .all()
    .find((x) => carnet.cleTexte(x.titre) === cle);
  if (deja) {
    const elem = ligneVersIncubateur(deja);
    return { ok: true, dejaLa: true, element: elem, item: elem };
  }

  const id = corps.id && /^[A-Za-z0-9:_.\-]{1,120}$/.test(String(corps.id))
    ? String(corps.id)
    : `inc-${crypto.randomUUID()}`;
  const note = corps.note || corps.description ? String(corps.note || corps.description).trim().slice(0, 2000) : null;
  const domaineBrut = corps.domaine || corps.categorieVie || corps.projet || null;
  const domaine = domaineBrut ? nettoyerTexte(domaineBrut, 60) : null;
  const origine = nettoyerTexte(corps.origine || "remy", 40) || "remy";

  d.prepare(`
    INSERT INTO incubateur (id, titre, note, domaine, origine, statut, cree_a, maj_a, supprime)
    VALUES (?, ?, ?, ?, ?, 'en_sommeil', ?, ?, 0)
    ON CONFLICT(id) DO UPDATE SET
      titre = excluded.titre, note = excluded.note, domaine = excluded.domaine,
      statut = 'en_sommeil', supprime = 0, maj_a = excluded.maj_a
  `).run(id, titre, note, domaine, origine, maintenant, maintenant);

  const cree = d.prepare("SELECT * FROM incubateur WHERE id = ?").get(id);
  const elem = ligneVersIncubateur(cree);
  if (!corps._sansCompteurAutonomie) {
    try {
      noterSuccesAutonomie(["incubateur"], { maintenant });
    } catch {}
  }
  return { ok: true, element: elem, item: elem };
}

export function promouvoirIncubateur(idBrut, corps = {}, { maintenant = Date.now() } = {}) {
  const id = String(idBrut || "").trim();
  const d = db();
  const item = d.prepare("SELECT * FROM incubateur WHERE id = ? AND supprime = 0").get(id);
  if (!item) throw Object.assign(new Error("Idée introuvable dans l'Incubateur."), { statut: 404 });

  const cible = corps.cible === "projet" || corps.vers === "projet" ? "projet" : "tache";
  let promuVers = null;
  let cree = null;

  if (cible === "projet") {
    const p = creerProjetRemy(corps.nom || corps.titre || item.titre, {
      horaire: corps.horaire || item.domaine || null,
      origine: "incubateur",
      maintenant,
    });
    promuVers = `motion:${p.id}`;
    cree = { type: "projet", ...p };
  } else {
    const [res] = appliquerActions(
      [
        {
          type: "creer",
          nom: corps.nom || corps.titre || item.titre,
          description: corps.note ?? item.note ?? undefined,
          duree: corps.dureeMin ?? corps.duree ?? 45,
          priorite: corps.priorite || "MEDIUM",
          projet: corps.projet || null,
          horaire: corps.horaire || item.domaine || null,
          echeance: corps.echeance || null,
          echeance_type: corps.echeanceType || "souple",
        },
      ],
      { origine: "incubateur", maintenant },
    );
    if (!res?.ok) throw Object.assign(new Error(res?.erreur || "Promotion en tâche impossible"), { statut: 400 });
    promuVers = res.taskId;
    cree = { type: "tache", id: res.taskId, nom: res.nom };
  }

  d.prepare("UPDATE incubateur SET statut = 'promu', promu_vers = ?, maj_a = ? WHERE id = ?").run(
    promuVers,
    maintenant,
    id,
  );
  const maj = d.prepare("SELECT * FROM incubateur WHERE id = ?").get(id);
  const elem = ligneVersIncubateur(maj);
  return {
    ok: true,
    cible,
    element: elem,
    item: elem,
    cree,
    ...(cible === "tache" ? { tache: cree } : { projet: cree }),
  };
}

export function supprimerIncubateur(idBrut, { maintenant = Date.now() } = {}) {
  const id = String(idBrut || "").trim();
  const r = db().prepare("UPDATE incubateur SET supprime = 1, maj_a = ? WHERE id = ? AND supprime = 0").run(maintenant, id);
  if (!r.changes) throw Object.assign(new Error("Idée introuvable dans l'Incubateur."), { statut: 404 });
  return { ok: true, id };
}

// ============================================================================
// 3. LISTES & ARTICLES MULTI-SAISIE (courses / checklists sans créneau)
// ============================================================================

export function decouperArticlesTexte(texte) {
  const s = String(texte || "")
    .replace(/^(?:ajoute|ajouter|acheter|courses?\s*:?|il manque|prendre)\s+/i, "")
    .replace(/\s+(?:aux courses|sur la liste(?: de courses)?)\s*$/i, "")
    .trim();
  if (!s) return [];
  return s
    .split(/[,;\n]+/)
    .map((x) => nettoyerTexte(x, 200))
    .filter(Boolean)
    .slice(0, 50);
}

export function listerArticlesRapides() {
  const d = db();
  return d
    .prepare("SELECT * FROM listes_articles WHERE supprime = 0 ORDER BY liste, fait, ordre, cree_a")
    .all()
    .map((a) => ({
      id: a.id,
      liste: a.liste || "Courses",
      texte: a.texte,
      fait: Boolean(a.fait),
      ordre: a.ordre || 0,
      creeA: a.cree_a,
      majA: a.maj_a,
    }));
}

/**
 * Vue unifiée servie par `GET /api/listes` :
 * - `listes` conserve 100 % la structure de `carnet.lireListes()` (pour ne casser
 *   aucun test existant du carnet/site), enrichie des listes créées uniquement via
 *   `POST /api/listes/articles` ;
 * - `articles` expose la liste plate de tous les articles actifs.
 */
export function lireListesUnifiees() {
  const listesCarnet = carnet.lireListes();
  const rapides = listerArticlesRapides();

  const parNom = new Map(listesCarnet.map((l) => [carnet.cleTexte(l.nom), l]));
  const idsElementsCarnet = new Set(listesCarnet.flatMap((l) => l.elements.map((e) => e.id)));

  const listes = listesCarnet.map((l) => ({ ...l, elements: [...l.elements] }));
  const parNomCopie = new Map(listes.map((l) => [carnet.cleTexte(l.nom), l]));

  for (const a of rapides) {
    if (idsElementsCarnet.has(a.id)) continue;
    const cle = carnet.cleTexte(a.liste || "Courses") || "courses";
    let cible = parNomCopie.get(cle);
    if (!cible) {
      cible = {
        id: `liste-${cle.replace(/\s+/g, "-").slice(0, 40)}`,
        nom: a.liste || "Courses",
        ordre: 99,
        majA: a.majA,
        elements: [],
      };
      listes.push(cible);
      parNomCopie.set(cle, cible);
    }
    if (!cible.elements.some((e) => carnet.cleTexte(e.texte) === carnet.cleTexte(a.texte) && e.fait === a.fait)) {
      cible.elements.push({ id: a.id, texte: a.texte, fait: a.fait, ordre: a.ordre });
    }
  }

  void parNom;
  const articles = [
    ...rapides,
    ...listesCarnet.flatMap((l) =>
      l.elements
        .filter((e) => !rapides.some((r) => r.id === e.id))
        .map((e) => ({ id: e.id, liste: l.nom, texte: e.texte, fait: e.fait, ordre: e.ordre, majA: l.majA })),
    ),
  ];

  return { listes, articles };
}

export function ajouterArticlesRapides(corps = {}, { maintenant = Date.now() } = {}) {
  const nomListe = nettoyerTexte(corps.liste || "Courses", 80) || "Courses";
  const bruts = Array.isArray(corps.articles)
    ? corps.articles.flatMap((x) => (typeof x === "string" ? decouperArticlesTexte(x) : [nettoyerTexte(x?.texte, 200)])).filter(Boolean)
    : decouperArticlesTexte(corps.texte ?? corps.nom ?? "");

  if (!bruts.length) {
    throw Object.assign(new Error("Aucun article à ajouter."), { statut: 400 });
  }

  const d = db();
  const ouverts = new Map();
  for (const r of d.prepare("SELECT id, texte FROM listes_articles WHERE supprime = 0 AND fait = 0 AND LOWER(liste) = LOWER(?)").all(nomListe)) {
    const k = carnet.cleTexte(r.texte);
    if (k && !ouverts.has(k)) ouverts.set(k, r);
  }

  const ajoutes = [];
  const dejaLa = [];

  transaction(() => {
    bruts.forEach((txt, idx) => {
      const k = carnet.cleTexte(txt);
      if (!k) return;
      if (ouverts.has(k)) {
        const ex = ouverts.get(k);
        dejaLa.push({ id: ex.id, texte: ex.texte });
        return;
      }
      const id = `art-${crypto.randomUUID()}`;
      const ordre = (maintenant % 1_000_000_000) + idx;
      d.prepare(`
        INSERT INTO listes_articles (id, liste, texte, fait, ordre, origine, cree_a, maj_a, supprime)
        VALUES (?, ?, ?, 0, ?, ?, ?, ?, 0)
      `).run(id, nomListe, txt, ordre, nettoyerTexte(corps.origine || "remy", 40), maintenant, maintenant);
      const art = { id, liste: nomListe, texte: txt, fait: false, ordre };
      ouverts.set(k, art);
      ajoutes.push(art);
    });

    // Si une liste de même nom existe déjà dans le carnet, synchroniser aussi ses éléments
    const listeCarnet = carnet.lireListes().find((l) => carnet.cleTexte(l.nom) === carnet.cleTexte(nomListe));
    if (listeCarnet && ajoutes.length) {
      try {
        carnet.ecrireElements(
          listeCarnet.id,
          ajoutes.map((a) => ({ id: a.id, texte: a.texte, fait: false })),
        );
      } catch {}
    }
  });

  if (ajoutes.length && !corps._sansCompteurAutonomie) {
    try {
      noterSuccesAutonomie(["courses"], { maintenant });
    } catch {}
  }

  return { ok: true, liste: nomListe, articles: ajoutes, ajoutes, dejaLa };
}

export function estListeVirtuelle(idListe) {
  const id = String(idListe || "").trim();
  if (!id.startsWith("liste-")) return false;
  const enCarnet = db().prepare("SELECT id FROM listes WHERE id = ? AND supprimee = 0").get(id);
  return !enCarnet;
}

export function nomDeListeVirtuelle(idListe) {
  const id = String(idListe || "").trim();
  const existante = lireListesUnifiees().listes.find((l) => l.id === id);
  if (existante?.nom) return existante.nom;
  const slug = id.replace(/^liste-/, "").replace(/-/g, " ").trim();
  if (!slug || slug.toLowerCase() === "courses") return "Courses";
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

/**
 * Route unifiée pour `POST /api/listes/:id/elements` :
 * - si `:id` est un id virtuel `liste-*` (ex. `liste-courses` créé par la V2),
 *   écrit directement dans `listes_articles` sans 404 ;
 * - accepte la saisie multi-articles séparée par virgules ou retours à la ligne
 *   aussi bien sur les listes virtuelles que sur les listes du carnet.
 */
export function ecrireElementsListeUnifiee(idListeBrut, corps = {}, { maintenant = Date.now() } = {}) {
  const idListe = String(idListeBrut || "").trim();

  if (!estListeVirtuelle(idListe)) {
    const elementsBruts = Array.isArray(corps?.elements)
      ? corps.elements
      : corps?.texte || corps?.articles
        ? decouperArticlesTexte(Array.isArray(corps.articles) ? corps.articles.join(", ") : corps.texte).map((txt, idx) => ({
            id: `art-${crypto.randomUUID()}-${idx}`,
            texte: txt,
            fait: false,
          }))
        : null;
    if (!Array.isArray(elementsBruts) || !elementsBruts.length) {
      return carnet.ecrireElements(idListe, elementsBruts);
    }
    const d = db();
    const connus = new Set(
      elementsBruts
        .filter((e) => e?.id && d.prepare("SELECT id FROM elements_liste WHERE id = ?").get(String(e.id)))
        .map((e) => String(e.id)),
    );
    const elementsDeplies = [];
    for (const e of elementsBruts) {
      if (e && !e.fait && e.id && !connus.has(String(e.id)) && typeof e.texte === "string" && /[,;\n]/.test(e.texte)) {
        const morceaux = decouperArticlesTexte(e.texte);
        if (morceaux.length > 1) {
          morceaux.forEach((m, idx) => {
            elementsDeplies.push({
              ...e,
              id: idx === 0 ? e.id : `art-${crypto.randomUUID()}`,
              texte: m,
            });
          });
          continue;
        }
      }
      elementsDeplies.push(e);
    }
    return carnet.ecrireElements(idListe, elementsDeplies);
  }

  const nomListe = nomDeListeVirtuelle(idListe);
  if (!Array.isArray(corps?.elements)) {
    if (corps?.texte !== undefined || Array.isArray(corps?.articles)) {
      return ajouterArticlesRapides({ ...corps, liste: nomListe }, { maintenant });
    }
    throw new carnet.ErreurCarnet(400, "Aucun article");
  }
  if (!corps.elements.length) {
    throw new carnet.ErreurCarnet(400, "Aucun article");
  }

  const d = db();
  const ouverts = new Map();
  for (const r of d
    .prepare("SELECT id, texte FROM listes_articles WHERE supprime = 0 AND fait = 0 AND LOWER(liste) = LOWER(?)")
    .all(nomListe)) {
    const k = carnet.cleTexte(r.texte);
    if (k && !ouverts.has(k)) ouverts.set(k, r);
  }

  const ajoutes = [];
  const dejaLa = [];

  transaction(() => {
    let rang = 0;
    for (const e of corps.elements.slice(0, 100)) {
      const eid = e?.id && /^[A-Za-z0-9:_.\-]{1,160}$/.test(String(e.id)) ? String(e.id) : null;
      const existant = eid ? d.prepare("SELECT * FROM listes_articles WHERE id = ?").get(eid) : null;
      if (existant) {
        const txt = e.texte !== undefined ? nettoyerTexte(e.texte, 200) || existant.texte : existant.texte;
        const fait = e.fait !== undefined ? (e.fait ? 1 : 0) : existant.fait;
        const ordre = Number.isFinite(Number(e.ordre)) ? Math.round(Number(e.ordre)) : existant.ordre;
        d.prepare(
          "UPDATE listes_articles SET liste = ?, texte = ?, fait = ?, ordre = ?, supprime = 0, maj_a = ? WHERE id = ?",
        ).run(nomListe, txt, fait, ordre, maintenant, eid);
        continue;
      }

      const textes = !e?.fait && typeof e?.texte === "string" && /[,;\n]/.test(e.texte)
        ? decouperArticlesTexte(e.texte)
        : [nettoyerTexte(e?.texte, 200)].filter(Boolean);
      if (!textes.length) throw new carnet.ErreurCarnet(400, "article vide");

      textes.forEach((txt, idx) => {
        const k = carnet.cleTexte(txt);
        const idCible = idx === 0 && eid ? eid : `art-${crypto.randomUUID()}`;
        if (!e?.fait && k && ouverts.has(k)) {
          const ex = ouverts.get(k);
          dejaLa.push({ id: idCible, existant: ex.id, texte: txt });
          return;
        }
        const ordre = Number.isFinite(Number(e?.ordre))
          ? Math.round(Number(e.ordre)) + idx
          : (maintenant % 1_000_000_000) + rang++;
        const faitNum = e?.fait ? 1 : 0;
        d.prepare(`
          INSERT INTO listes_articles (id, liste, texte, fait, ordre, origine, cree_a, maj_a, supprime)
          VALUES (?, ?, ?, ?, ?, 'remy', ?, ?, 0)
          ON CONFLICT(id) DO UPDATE SET
            liste = excluded.liste, texte = excluded.texte, fait = excluded.fait,
            ordre = excluded.ordre, supprime = 0, maj_a = excluded.maj_a
        `).run(idCible, nomListe, txt, faitNum, ordre, maintenant, maintenant);
        const art = { id: idCible, liste: nomListe, texte: txt, fait: Boolean(faitNum), ordre };
        if (!faitNum && k) ouverts.set(k, art);
        ajoutes.push(art);
      });
    }
  });

  if (ajoutes.length) {
    try {
      noterSuccesAutonomie(["courses"], { maintenant });
    } catch {}
  }

  return { ok: true, liste: nomListe, articles: ajoutes, ajoutes, dejaLa };
}

export function modifierElementListeUnifiee(idListeBrut, idElementBrut, corps = {}, { maintenant = Date.now() } = {}) {
  const idListe = String(idListeBrut || "").trim();
  const eid = String(idElementBrut || "").trim();
  const d = db();

  if (!estListeVirtuelle(idListe)) {
    const res = carnet.ecrireElements(idListe, [{ ...corps, id: eid }]);
    const rRapide = d.prepare("SELECT * FROM listes_articles WHERE id = ?").get(eid);
    if (rRapide) {
      const txt = corps.texte !== undefined ? nettoyerTexte(corps.texte, 200) || rRapide.texte : rRapide.texte;
      const fait = corps.fait !== undefined ? (corps.fait ? 1 : 0) : rRapide.fait;
      d.prepare("UPDATE listes_articles SET texte = ?, fait = ?, supprime = 0, maj_a = ? WHERE id = ?").run(
        txt,
        fait,
        maintenant,
        eid,
      );
    }
    return res;
  }

  const nomListe = nomDeListeVirtuelle(idListe);
  const existant = d.prepare("SELECT * FROM listes_articles WHERE id = ?").get(eid);
  if (existant) {
    const txt = corps.texte !== undefined ? nettoyerTexte(corps.texte, 200) || existant.texte : existant.texte;
    const fait = corps.fait !== undefined ? (corps.fait ? 1 : 0) : existant.fait;
    const ordre = Number.isFinite(Number(corps.ordre)) ? Math.round(Number(corps.ordre)) : existant.ordre;
    d.prepare(
      "UPDATE listes_articles SET liste = ?, texte = ?, fait = ?, ordre = ?, supprime = 0, maj_a = ? WHERE id = ?",
    ).run(nomListe, txt, fait, ordre, maintenant, eid);
    return { ok: true, dejaLa: [], article: { id: eid, liste: nomListe, texte: txt, fait: Boolean(fait) } };
  }

  return ecrireElementsListeUnifiee(idListe, { elements: [{ ...corps, id: eid }] }, { maintenant });
}

export function supprimerElementListeUnifiee(idListeBrut, idElementBrut, { maintenant = Date.now() } = {}) {
  const idListe = String(idListeBrut || "").trim();
  const eid = String(idElementBrut || "").trim();
  const d = db();

  if (!estListeVirtuelle(idListe)) {
    const r = carnet.supprimerElement(idListe, eid);
    d.prepare("UPDATE listes_articles SET supprime = 1, maj_a = ? WHERE id = ?").run(maintenant, eid);
    return r;
  }

  d.prepare("UPDATE listes_articles SET supprime = 1, maj_a = ? WHERE id = ?").run(maintenant, eid);
  d.prepare("UPDATE elements_liste SET supprime = 1, maj_a = ? WHERE id = ?").run(maintenant, eid);
  return { ok: true };
}

export function retirerElementsListeUnifiee(idListeBrut, ids, { maintenant = Date.now() } = {}) {
  const idListe = String(idListeBrut || "").trim();
  if (!Array.isArray(ids) || !ids.length) throw new carnet.ErreurCarnet(400, "Aucun article");
  const d = db();

  if (!estListeVirtuelle(idListe)) {
    const r = carnet.retirerElements(idListe, ids);
    const st = d.prepare("UPDATE listes_articles SET supprime = 1, maj_a = ? WHERE id = ? AND supprime = 0");
    transaction(() => {
      for (const x of ids.slice(0, 1000)) st.run(maintenant, String(x));
    });
    return r;
  }

  let retires = 0;
  transaction(() => {
    const st = d.prepare("UPDATE listes_articles SET supprime = 1, maj_a = ? WHERE id = ? AND supprime = 0");
    for (const x of [...new Set(ids.slice(0, 1000).map(String))]) {
      retires += st.run(maintenant, x).changes;
    }
  });
  return { ok: true, retires };
}

export function ecrireListeUnifiee(idListeBrut, corps = {}, { maintenant = Date.now() } = {}) {
  const idListe = String(idListeBrut || "").trim();
  if (!estListeVirtuelle(idListe)) return carnet.ecrireListe(idListe, corps);
  const ancienNom = nomDeListeVirtuelle(idListe);
  const nouveauNom = nettoyerTexte(corps.nom, 80);
  if (!nouveauNom) throw new carnet.ErreurCarnet(400, "nom de liste vide");
  db()
    .prepare("UPDATE listes_articles SET liste = ?, maj_a = ? WHERE supprime = 0 AND LOWER(liste) = LOWER(?)")
    .run(nouveauNom, maintenant, ancienNom);
  return { ok: true, id: idListe, nom: nouveauNom };
}

export function supprimerListeUnifiee(idListeBrut, { maintenant = Date.now() } = {}) {
  const idListe = String(idListeBrut || "").trim();
  if (!estListeVirtuelle(idListe)) return carnet.supprimerListe(idListe);
  const nomListe = nomDeListeVirtuelle(idListe);
  db()
    .prepare("UPDATE listes_articles SET supprime = 1, maj_a = ? WHERE supprime = 0 AND LOWER(liste) = LOWER(?)")
    .run(maintenant, nomListe);
  return { ok: true };
}

export function modifierArticleRapide(idBrut, corps = {}, { maintenant = Date.now() } = {}) {
  const id = String(idBrut || "").trim();
  const d = db();
  const r = d.prepare("SELECT * FROM listes_articles WHERE id = ? AND supprime = 0").get(id);
  const el = d.prepare("SELECT * FROM elements_liste WHERE id = ? AND supprime = 0").get(id);
  if (!r && !el) throw Object.assign(new Error("Article introuvable."), { statut: 404 });

  transaction(() => {
    if (r) {
      const texte = corps.texte !== undefined ? nettoyerTexte(corps.texte, 200) || r.texte : r.texte;
      const fait = typeof corps.fait === "boolean" ? (corps.fait ? 1 : 0) : r.fait;
      const liste = corps.liste !== undefined ? nettoyerTexte(corps.liste, 80) || r.liste : r.liste;
      d.prepare("UPDATE listes_articles SET texte = ?, fait = ?, liste = ?, maj_a = ? WHERE id = ?").run(
        texte,
        fait,
        liste,
        maintenant,
        id,
      );
    }
    if (el) {
      const texte = corps.texte !== undefined ? nettoyerTexte(corps.texte, 200) || el.texte : el.texte;
      const fait = typeof corps.fait === "boolean" ? (corps.fait ? 1 : 0) : el.fait;
      d.prepare("UPDATE elements_liste SET texte = ?, fait = ?, maj_a = ? WHERE id = ?").run(texte, fait, maintenant, id);
    }
  });

  const apres = d.prepare("SELECT * FROM listes_articles WHERE id = ?").get(id) ||
    d.prepare("SELECT * FROM elements_liste WHERE id = ?").get(id);
  return {
    ok: true,
    article: {
      id,
      liste: apres.liste || null,
      texte: apres.texte,
      fait: Boolean(apres.fait),
    },
  };
}

export function supprimerArticleRapide(idBrut, { maintenant = Date.now() } = {}) {
  const id = String(idBrut || "").trim();
  const d = db();
  let changes = 0;
  transaction(() => {
    changes += d.prepare("UPDATE listes_articles SET supprime = 1, maj_a = ? WHERE id = ? AND supprime = 0").run(maintenant, id).changes;
    changes += d.prepare("UPDATE elements_liste SET supprime = 1, maj_a = ? WHERE id = ? AND supprime = 0").run(maintenant, id).changes;
  });
  if (!changes) throw Object.assign(new Error("Article introuvable."), { statut: 404 });
  return { ok: true, id };
}

// ============================================================================
// 4. AUTONOMIE PAR FAMILLE D'ACTIONS (`0 | 1 | 2`)
// ============================================================================

export const AUTONOMIE_DEFAUT = [
  {
    famille: "courses",
    libelle: "Courses & listes rapides",
    description: "Ranger directement des articles dans une liste sans polluer l'agenda.",
    niveau: 2,
    verrouille: 0,
  },
  {
    famille: "incubateur",
    libelle: "Idées dans l'Incubateur",
    description: "Capturer une idée floue ou nocturne en maturation hors du planning.",
    niveau: 2,
    verrouille: 0,
  },
  {
    famille: "rappels_simples",
    libelle: "Rappels ponctuels",
    description: "Créer ou ajuster un rappel simple avec reçu et annulation.",
    niveau: 1,
    verrouille: 0,
  },
  {
    famille: "replanif_mineure",
    libelle: "Ajustements de tâches flexibles",
    description: "Déplacer des tâches souples autour des imprévus sans toucher aux épingles.",
    niveau: 1,
    verrouille: 0,
  },
  {
    famille: "echeance_ferme",
    libelle: "Échéances fermes & arbitrages",
    description: "Modifier une échéance ferme ou appliquer un scénario de soulagement.",
    niveau: 0,
    verrouille: 0,
  },
  {
    famille: "agenda_externe",
    libelle: "Rendez-vous & engagements avec tiers",
    description: "Créer, déplacer ou supprimer un rendez-vous confirmé.",
    niveau: 0,
    verrouille: 1,
  },
];

function semerAutonomieSiVide(d = db()) {
  const n = d.prepare("SELECT COUNT(*) AS n FROM autonomie_regles").get().n;
  if (n > 0) return;
  const maintenant = Date.now();
  const ins = d.prepare(`
    INSERT OR IGNORE INTO autonomie_regles
      (famille, libelle, description, niveau, succes_count, annulations_count, verrouille, maj_a)
    VALUES (?, ?, ?, ?, 0, 0, ?, ?)
  `);
  for (const r of AUTONOMIE_DEFAUT) {
    ins.run(r.famille, r.libelle, r.description, r.niveau, r.verrouille, maintenant);
  }
}

export function lireAutonomie({ creerBase = true } = {}) {
  if (!creerBase && !fs.existsSync(cheminBase())) {
    const regles = AUTONOMIE_DEFAUT.map((r) => ({
      famille: r.famille,
      libelle: r.libelle,
      description: r.description || "",
      niveau: r.niveau,
      succesCount: 0,
      annulationsCount: 0,
      verrouille: Boolean(r.verrouille),
      suggestionHausse: false,
      majA: 0,
    }));
    const niveaux = Object.fromEntries(regles.map((r) => [r.famille, r.niveau]));
    return { regles, niveaux, parFamille: niveaux, suggestionsHausse: [] };
  }
  const d = db();
  semerAutonomieSiVide(d);
  const regles = d
    .prepare("SELECT * FROM autonomie_regles ORDER BY rowid")
    .all()
    .map((r) => {
      const succesCount = r.succes_count || 0;
      const annulationsCount = r.annulations_count || 0;
      const verrouille = Boolean(r.verrouille);
      const suggestionHausse = !verrouille && r.niveau < 2 && succesCount >= 5 && annulationsCount === 0;
      return {
        famille: r.famille,
        libelle: r.libelle,
        description: r.description || "",
        niveau: r.niveau,
        succesCount,
        annulationsCount,
        verrouille,
        suggestionHausse,
        majA: r.maj_a,
      };
    });
  const niveaux = Object.fromEntries(regles.map((r) => [r.famille, r.niveau]));
  const suggestionsHausse = regles.filter((r) => r.suggestionHausse).map((r) => r.famille);
  return { regles, niveaux, parFamille: niveaux, suggestionsHausse };
}

export function modifierAutonomie(corps = {}, { maintenant = Date.now() } = {}) {
  const d = db();
  semerAutonomieSiVide(d);

  const misesAJour = [];
  const sourceMap = corps?.regles || corps?.niveaux;
  if (Array.isArray(sourceMap)) {
    for (const r of sourceMap) {
      if (r && typeof r.famille === "string" && r.niveau !== undefined) {
        misesAJour.push([r.famille, Number(r.niveau), r.libelle]);
      }
    }
  } else if (sourceMap && typeof sourceMap === "object") {
    for (const [famille, niv] of Object.entries(sourceMap)) {
      misesAJour.push([famille, Number(typeof niv === "object" ? niv?.niveau : niv), niv?.libelle]);
    }
  } else if (typeof corps?.famille === "string" && corps.niveau !== undefined) {
    misesAJour.push([corps.famille, Number(corps.niveau), corps.libelle]);
  }

  if (!misesAJour.length) {
    throw Object.assign(new Error("Attendu : { regles: { famille: 0|1|2 } } ou { famille, niveau }."), { statut: 400 });
  }

  transaction(() => {
    for (const [familleBrute, nivBrut, libelle] of misesAJour) {
      const famille = String(familleBrute).trim().slice(0, 60);
      if (!famille || ![0, 1, 2].includes(nivBrut)) {
        throw Object.assign(new Error(`Niveau d'autonomie invalide pour « ${famille} » (attendu : 0, 1 ou 2).`), { statut: 400 });
      }
      const existant = d.prepare("SELECT * FROM autonomie_regles WHERE famille = ?").get(famille);
      if (existant?.verrouille) {
        if (nivBrut > existant.niveau) {
          throw Object.assign(
            new Error(`La famille « ${existant.libelle || famille} » est verrouillée au niveau ${existant.niveau} et ne peut pas être élevée.`),
            { statut: 403, code: "autonomie_verrouillee" },
          );
        }
        d.prepare("UPDATE autonomie_regles SET niveau = ?, maj_a = ? WHERE famille = ?").run(existant.niveau, maintenant, famille);
      } else if (existant) {
        d.prepare("UPDATE autonomie_regles SET niveau = ?, maj_a = ? WHERE famille = ?").run(nivBrut, maintenant, famille);
      } else {
        d.prepare(`
          INSERT INTO autonomie_regles (famille, libelle, description, niveau, succes_count, annulations_count, verrouille, maj_a)
          VALUES (?, ?, '', ?, 0, 0, 0, ?)
        `).run(famille, nettoyerTexte(libelle || famille, 80), nivBrut, maintenant);
      }
    }
  });

  return { ok: true, ...lireAutonomie() };
}

export function famillesPourEcriture({ source, origine = "", actions = [] } = {}) {
  const fams = new Set();
  if (source === "agenda") {
    fams.add("agenda_externe");
    return [...fams];
  }
  if (source === "carnet") {
    for (const a of actions || []) {
      if (a?.type === "liste") fams.add("courses");
      else if (a?.type === "incubateur") fams.add("incubateur");
      else if (a?.type === "rappel") fams.add("rappels_simples");
    }
    if (!fams.size) fams.add("rappels_simples");
    return [...fams];
  }
  if (String(origine || "").startsWith("soulager")) {
    fams.add("echeance_ferme");
  }
  for (const a of actions || []) {
    if (!a || typeof a !== "object") continue;
    if (a.type === "incuber" || a.type === "incubateur") {
      fams.add("incubateur");
      continue;
    }
    const echType = String(a.echeance_type ?? a.echeanceType ?? a.deadlineType ?? "").toLowerCase();
    if (echType === "ferme" || echType === "hard" || a.heuresSup === true || a.heures_sup === true) {
      fams.add("echeance_ferme");
    } else {
      fams.add("replanif_mineure");
    }
  }
  if (!fams.size) fams.add("replanif_mineure");
  return [...fams];
}

export function noterSuccesAutonomie(familles = [], { maintenant = Date.now() } = {}) {
  const d = db();
  semerAutonomieSiVide(d);
  const st = d.prepare("UPDATE autonomie_regles SET succes_count = succes_count + 1, maj_a = ? WHERE famille = ?");
  for (const f of [...new Set((familles || []).filter(Boolean))]) {
    st.run(maintenant, String(f));
  }
}

export function noterAnnulationAutonomie(familles = [], { maintenant = Date.now() } = {}) {
  const d = db();
  semerAutonomieSiVide(d);
  const st = d.prepare("UPDATE autonomie_regles SET annulations_count = annulations_count + 1, maj_a = ? WHERE famille = ?");
  for (const f of [...new Set((familles || []).filter(Boolean))]) {
    st.run(maintenant, String(f));
  }
}

export function texteAutonomiePourChat() {
  try {
    const { regles } = lireAutonomie({ creerBase: false });
    if (!regles?.length) return "";
    const LIBELLES_NIV = {
      0: "0 (confirmation stricte obligatoire)",
      1: "1 (proposition avec reçu annulable)",
      2: "2 (autonomie fluide acquise)",
    };
    const lignes = regles.map(
      (r) =>
        `- ${r.libelle} [${r.famille}] : niveau ${LIBELLES_NIV[r.niveau] ?? r.niveau}` +
        (r.verrouille ? " · verrouillé" : "") +
        (r.suggestionHausse ? ` · (${r.succesCount} succès sans annulation : hausse suggérable)` : ""),
    );
    return lignes.join("\n");
  } catch {
    return "";
  }
}

// ============================================================================
// 5. BILANS DU SOIR STRUCTURÉS (tendance énergie / motivation / avancement)
// ============================================================================

const CLE_BILANS_META = "rituel.bilans_recents";
const AVANCEMENTS_CONNUS = {
  vrai_pas: { code: "vrai_pas", libelle: "vrai pas" },
  hache: { code: "hache", libelle: "haché" },
  "haché": { code: "hache", libelle: "haché" },
  sur_place: { code: "sur_place", libelle: "sur place" },
};

export function normaliserCurseursBilan(body = {}) {
  const lireScoreDix = (v) => {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(1, Math.min(10, Math.round(n)));
  };

  const energie = lireScoreDix(body?.energie);
  const motivation = lireScoreDix(body?.motivation);

  let avancement = null;
  let avancementLibelle = null;
  const avBrut = body?.avancement;
  if (avBrut !== null && avBrut !== undefined && avBrut !== "" && typeof avBrut !== "boolean") {
    const cle = String(avBrut).trim().toLowerCase();
    if (AVANCEMENTS_CONNUS[cle]) {
      avancement = AVANCEMENTS_CONNUS[cle].code;
      avancementLibelle = AVANCEMENTS_CONNUS[cle].libelle;
    } else if (Number.isFinite(Number(avBrut))) {
      const score = Math.max(1, Math.min(10, Math.round(Number(avBrut))));
      avancement = score;
      avancementLibelle = `${score}/10`;
    } else {
      const propre = nettoyerTexte(avBrut, 40);
      if (propre) {
        avancement = propre;
        avancementLibelle = propre;
      }
    }
  }

  const curseursTexte = [];
  if (energie !== null) curseursTexte.push(`énergie ${energie}/10`);
  if (motivation !== null) curseursTexte.push(`motivation ${motivation}/10`);
  if (avancementLibelle) curseursTexte.push(`avancement ${avancementLibelle}`);

  return {
    energie,
    motivation,
    avancement,
    avancementLibelle,
    curseursTexte,
  };
}

export function enregistrerBilanStructure(entree = {}, { maintenant = Date.now(), tz = TZ } = {}) {
  const d = db();
  const jour = entree.jour || jourLocalDe(maintenant, tz);
  const existants = lireJSON(d.prepare("SELECT valeur FROM meta WHERE cle = ?").get(CLE_BILANS_META)?.valeur, []) || [];
  const item = {
    ts: maintenant,
    jour,
    energie: entree.energie ?? null,
    motivation: entree.motivation ?? null,
    avancement: entree.avancement ?? null,
    ressenti: nettoyerTexte(entree.ressenti || "", 300) || null,
  };
  const filtres = existants.filter((x) => x && typeof x === "object" && x.jour !== jour);
  const nouveaux = [item, ...filtres].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 21);
  d.prepare("INSERT INTO meta (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur").run(
    CLE_BILANS_META,
    JSON.stringify(nouveaux),
  );
  return item;
}

export function lireBilansStructures({ limite = 7, maintenant = Date.now() } = {}) {
  try {
    if (!fs.existsSync(cheminBase())) return [];
    const liste = lireJSON(db().prepare("SELECT valeur FROM meta WHERE cle = ?").get(CLE_BILANS_META)?.valeur, []) || [];
    return liste
      .filter((x) => x && typeof x === "object" && Number.isFinite(x.ts) && maintenant - x.ts <= 14 * 86_400_000)
      .sort((a, b) => b.ts - a.ts)
      .slice(0, limite);
  } catch {
    return [];
  }
}
