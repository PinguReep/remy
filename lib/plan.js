// Chef d'orchestre du plan de Rémy (`cadence-moteur` en `worker_thread` dédié).
//
// Garanties :
//   1. Zéro gel de la boucle HTTP : `planifier`, `simuler`, `quePourPasser` et
//      `soulager` tournent dans `lib/plan-worker.js` ;
//   2. File d'attente avec coalescence des recalculs intermédiaires et annulation
//      des simulations obsolètes (`AbortSignal` / clé de remplacement) ;
//   3. `worker.unref()` au repos pour ne jamais retenir la sortie du processus
//      Node ou des tests, `worker.ref()` pendant un calcul ;
//   4. Cache SQLite dans `plans` (50 derniers gardés) avec empreinte d'entrée :
//      deux `GET /api/plan` sans changement rendent le même `calculeA`.

import crypto from "node:crypto";
import { Worker } from "node:worker_threads";
import { depuisMotion, ecart as calculerEcart } from "cadence-moteur";
import { db, lireJSON } from "./db.js";
import * as carnet from "./carnet.js";
import { lirePriorites } from "./priorites.js";
import { TZ } from "./activite.js";
import { jourLocalDe, ajouterJoursISO } from "./recurrentes-remy.js";
import { listerHorairesNommes, pourMoteur, resoudreIdHoraire } from "./horaires-remy.js";
import {
  listerTachesBrutes,
  listerProjetsRemy,
  versMotion,
  versEntreeMoteur,
  lireSurchargesPlan,
} from "./taches.js";
import { statsCalibration } from "./productivite.js";
import {
  sourceTachesActive,
  sourceAgendaActive,
  agenda as lireAgenda,
  creneauxOccupes,
  _enregistrerEnrichisseurPlan,
} from "./sources.js";
import { tachesMotion, tachesConnues as tachesMotionConnues } from "./motion.js";

const MIN = 60_000;
const JOUR_MS = 86_400_000;
const FRAICHEUR_PLAN_MS = 10 * MIN;
const MAX_PLANS_STOCKES = 50;

// ============================================================================
// 1. GESTIONNAIRE DU WORKER DÉDIÉ AVEC FILE & ANNULATION DES OBSOLÈTES
// ============================================================================

let workerInstance = null;
let enVol = null; // { id, resolve, reject }
const fileAttente = []; // [{ id, op, payload, cleRemplacement, signal, resolve, reject }]
let seqMessage = 0;

function assurerWorker() {
  if (workerInstance) return workerInstance;
  const w = new Worker(new URL("./plan-worker.js", import.meta.url));
  w.unref();

  w.on("message", (msg) => {
    if (!enVol || msg?.id !== enVol.id) return;
    const courant = enVol;
    enVol = null;
    pomperFile();
    if (msg.ok) courant.resolve(msg.resultat);
    else {
      const err = new Error(msg.erreur?.message || "Erreur plan-worker");
      err.name = msg.erreur?.name || "Error";
      courant.reject(err);
    }
  });

  w.on("error", (err) => {
    const courant = enVol;
    enVol = null;
    workerInstance = null;
    if (courant) courant.reject(err);
    pomperFile();
  });

  w.on("exit", (code) => {
    if (workerInstance === w) workerInstance = null;
    if (enVol) {
      const courant = enVol;
      enVol = null;
      courant.reject(new Error(`plan-worker arrêté (code ${code})`));
    }
    if (fileAttente.length) pomperFile();
  });

  workerInstance = w;
  return w;
}

function pomperFile() {
  if (enVol) return;
  while (fileAttente.length) {
    const suivant = fileAttente.shift();
    if (suivant.signal?.aborted) {
      suivant.reject(Object.assign(new Error("Calcul annulé (requête abandonnée)"), { code: "ANNULE" }));
      continue;
    }
    const w = assurerWorker();
    w.ref();
    enVol = suivant;
    w.postMessage({ id: suivant.id, op: suivant.op, payload: suivant.payload });
    return;
  }
  // Plus rien en cours ni en attente : libérer la boucle d'événements
  workerInstance?.unref();
}

export function appelerWorker(op, payload, { cleRemplacement = null, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("Calcul annulé"), { code: "ANNULE" }));
      return;
    }
    // Annuler dans la file toute requête intermédiaire obsolète portant la même clé
    if (cleRemplacement) {
      for (let i = fileAttente.length - 1; i >= 0; i--) {
        if (fileAttente[i].cleRemplacement === cleRemplacement) {
          const obsolete = fileAttente.splice(i, 1)[0];
          obsolete.reject(Object.assign(new Error("Remplacée par une requête plus récente"), { code: "REMPLACEE" }));
        }
      }
    }
    const item = {
      id: ++seqMessage,
      op,
      payload,
      cleRemplacement,
      signal,
      resolve,
      reject,
    };
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          const idx = fileAttente.indexOf(item);
          if (idx >= 0) {
            fileAttente.splice(idx, 1);
            item.reject(Object.assign(new Error("Calcul annulé"), { code: "ANNULE" }));
          }
        },
        { once: true },
      );
    }
    fileAttente.push(item);
    pomperFile();
  });
}

export async function arreterPlanWorker() {
  while (fileAttente.length) {
    const x = fileAttente.shift();
    x.reject(new Error("Arrêt du worker"));
  }
  if (workerInstance) {
    const w = workerInstance;
    workerInstance = null;
    await w.terminate().catch(() => {});
  }
}

// ============================================================================
// 2. PRÉPARATION DE L'ENTRÉE DU MOTEUR & EMPREINTE DE CACHE
// ============================================================================

function prioritesConfirmees() {
  try {
    return (lirePriorites().priorites || [])
      .filter((p) => p.classee === true && p.projetMotion)
      .map((p) => ({ titre: p.titre, projetId: String(p.projetMotion).replace(/^motion:/, "") }));
  } catch {
    return [];
  }
}

function dernierPlanStocke() {
  try {
    const r = db().prepare("SELECT * FROM plans ORDER BY calcule_a DESC, id DESC LIMIT 1").get();
    if (!r) return null;
    const plan = lireJSON(r.plan, null);
    if (!plan) return null;
    return {
      id: r.id,
      calculeA: r.calcule_a,
      declencheur: r.declencheur,
      empreinte: r.empreinte || null,
      plan,
    };
  } catch {
    return null;
  }
}

function enregistrerPlanStocke({ calculeA, declencheur, empreinte, plan }) {
  const d = db();
  d.prepare("INSERT INTO plans (calcule_a, declencheur, empreinte, plan) VALUES (?, ?, ?, ?)").run(
    calculeA,
    String(declencheur || "recalcul").slice(0, 160),
    empreinte || null,
    JSON.stringify(plan),
  );
  // Garder uniquement les 50 derniers plans
  d.prepare(
    `DELETE FROM plans WHERE id NOT IN (SELECT id FROM plans ORDER BY calcule_a DESC, id DESC LIMIT ${MAX_PLANS_STOCKES})`,
  ).run();
}

function appliquerSurchargesEntreeMotion(tachesMoteur, surcharges, horairesListe, etats) {
  return tachesMoteur.map((t) => {
    const id = String(t.id);
    const s = surcharges.get(id);
    const e = etats.get(id);
    const out = { ...t };
    if (e?.bloquee) out.enAttente = e.raison || true;
    if (e?.commenceeA) out.enCours = { depuis: e.commenceeA };
    if (!s) return out;
    if (s.horaire) out.horaire = resoudreIdHoraire(s.horaire, horairesListe) || s.horaire;
    if (s.echeanceType) out.echeanceType = s.echeanceType;
    if (s.heuresSup !== null) out.deborde = s.heuresSup;
    if (typeof s.dureeMin === "number") out.duree = s.dureeMin;
    if (Number.isFinite(s.libreA)) out.libreA = s.libreA;
    if (Number.isFinite(s.epingleDebut)) {
      out.epingle = {
        debut: s.epingleDebut,
        ...(Number.isFinite(s.epingleFin) && s.epingleFin > s.epingleDebut ? { fin: s.epingleFin } : {}),
      };
    }
    return out;
  });
}

export async function construireEntreePlan({ maintenant = Date.now(), tz = TZ, frais = false } = {}) {
  const srcTaches = sourceTachesActive();
  const srcAgenda = sourceAgendaActive();
  const horairesListe = listerHorairesNommes();
  const { horaires, horairesNommes } = pourMoteur(horairesListe);
  const etats = carnet.etatsTaches();
  const liens = carnet.blocages();
  const priorites = prioritesConfirmees();

  let tachesEntree = [];
  let lignesRemy = null;
  let projetsMap = null;

  if (srcTaches === "remy") {
    projetsMap = new Map(listerProjetsRemy({ inclureArchives: true }).map((p) => [p.id, p]));
    lignesRemy = listerTachesBrutes({ ouvertesSeulement: true, maintenant, tz });
    tachesEntree = lignesRemy.map((t) =>
      versEntreeMoteur(t, { etats, liens, horairesListe, projetsMap }),
    );
  } else {
    const brutesMotion = (frais ? await tachesMotion({ frais: true }).catch(() => null) : null) ||
      tachesMotionConnues() ||
      (await tachesMotion().catch(() => [])) ||
      [];
    const annotees = carnet.annoterTaches(brutesMotion, { etats, liens, maintenant });
    const conv = depuisMotion(annotees);
    const surcharges = lireSurchargesPlan();
    tachesEntree = appliquerSurchargesEntreeMotion(conv.taches || [], surcharges, horairesListe, etats);
  }

  const evenements = (await lireAgenda(maintenant - JOUR_MS, maintenant + 32 * JOUR_MS, { tz }).catch(() => [])) || [];
  const occupe = creneauxOccupes(evenements);

  const dernier = dernierPlanStocke();
  const precedent = dernier?.plan?.placements?.length
    ? {
        placements: dernier.plan.placements.slice(0, 600).map((p) => ({
          id: p.id,
          duree: p.duree,
          morceaux: p.morceaux,
        })),
      }
    : null;

  const empreinteBrute = JSON.stringify({
    jour: jourLocalDe(maintenant, tz),
    srcTaches,
    srcAgenda,
    taches: tachesEntree,
    horaires,
    horairesNommes,
    occupe,
    priorites,
  });
  const empreinte = crypto.createHash("sha1").update(empreinteBrute).digest("hex");

  return {
    entree: {
      maintenant,
      tz,
      taches: tachesEntree,
      priorites,
      horaires,
      horairesNommes,
      occupe,
      precedent,
    },
    empreinte,
    dernier,
    horairesListe,
    lignesRemy,
    projetsMap,
    srcTaches,
    srcAgenda,
  };
}

// ============================================================================
// 3. CALCUL, COALESCENCE ET FORMATAGE CONTRAT API (`/api/plan`)
// ============================================================================

function formaterPlanContrat(planBrut, { calculeA, declencheur, srcTaches, srcAgenda, horairesListe, tachesEntree = [], mouvements = new Map() }) {
  const parIdEntree = new Map((tachesEntree || []).map((t) => [String(t.id), t]));
  const placements = (planBrut?.placements || []).map((p) => {
    const te = parIdEntree.get(String(p.id));
    const morceaux = Array.isArray(p.morceaux) && p.morceaux.length ? p.morceaux : [{ debut: p.debut, fin: p.fin }];
    const mouv = mouvements.get(String(p.id));
    const code = p.raisons?.[0]?.code || p.regle || "rien";
    const estEpingleSam = Boolean(te?.epingle && code === "epinglee");
    let texte = estEpingleSam ? "Tu l'as placée ici." : p.raison || "Placée au premier créneau libre.";
    const details = [...(Array.isArray(p.details) ? p.details : [])];
    if (mouv?.avant && declencheur && declencheur !== "lecture") {
      const hAvant = new Intl.DateTimeFormat("fr-FR", {
        timeZone: planBrut.tz || TZ,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(mouv.avant.debut));
      if (estEpingleSam) {
        details.unshift(`Auparavant prévue ${hAvant}`);
      } else {
        details.unshift(texte);
        texte = `Déplacée de ${hAvant} : ${declencheur}`;
      }
    }
    return {
      ...p,
      tacheId: String(p.id),
      horaire: te?.horaire || null,
      epingle: te?.epingle ? { debut: te.epingle.debut, fin: te.epingle.fin || p.fin } : null,
      enCours: Boolean(p.enCours),
      etatPlan: p.etat || (p.tenue === false ? "casse" : "tient"),
      chunks: morceaux.map((m) => ({
        debut: m.debut,
        fin: m.fin,
        scheduledStart: new Date(m.debut).toISOString(),
        scheduledEnd: new Date(m.fin).toISOString(),
      })),
      pourquoi: {
        code,
        regle: p.regle || code,
        texte,
        details,
      },
    };
  });

  const nonPlacees = (planBrut?.nonPlaces || []).map((n) => {
    const code = n.raisons?.[0]?.code || n.genre || "non-placee";
    return {
      ...n,
      tacheId: String(n.id),
      etatPlan: n.etat || (n.genre === "ne-rentre-pas" ? "casse" : "tient"),
      pourquoi: {
        code,
        regle: n.genre || code,
        texte: n.raison || "Non placée.",
        details: planBrut?.explications?.[n.id]?.lignes?.slice(1) || [],
      },
    };
  });

  return {
    calculeA,
    declencheur: declencheur || "lecture",
    sourceTaches: srcTaches,
    sourceAgenda: srcAgenda,
    horairesNommes: horairesListe,
    placements,
    nonPlacees,
    nonPlaces: nonPlacees,
    charge: planBrut?.charge || [],
    risques: planBrut?.risques || [],
    aTrancher: planBrut?.aTrancher || [],
    explications: planBrut?.explications || {},
    statsCalibration: statsCalibration(),
  };
}

let recalculEnCours = null;
let recalculSuivantDeclencheur = null;
let recalculSuivantPromesse = null;

/**
 * Recalcule le plan dans le `worker_thread` dédié.
 * Si plusieurs écritures déclenchent un recalcul simultanément, les demandes
 * pendantes fusionnent en UN SEUL recalcul frais qui part dès la fin du courant.
 */
export async function recalculer(declencheur = "recalcul", { maintenant = Date.now(), tz = TZ } = {}) {
  if (recalculEnCours) {
    recalculSuivantDeclencheur = declencheur;
    if (!recalculSuivantPromesse) {
      recalculSuivantPromesse = recalculEnCours
        .catch(() => {})
        .then(() => {
          const d = recalculSuivantDeclencheur || declencheur;
          recalculSuivantDeclencheur = null;
          recalculSuivantPromesse = null;
          return executerRecalcul(d, { maintenant: Date.now(), tz });
        });
    }
    return recalculSuivantPromesse;
  }

  recalculEnCours = executerRecalcul(declencheur, { maintenant, tz }).finally(() => {
    recalculEnCours = null;
  });
  return recalculEnCours;
}

async function executerRecalcul(declencheur, { maintenant = Date.now(), tz = TZ } = {}) {
  const ctx = await construireEntreePlan({ maintenant, tz });
  const planMoteur = await appelerWorker("planifier", { entree: ctx.entree });

  const mouvements = new Map();
  if (ctx.dernier?.plan?.placements?.length) {
    try {
      const ec = calculerEcart(ctx.dernier.plan, planMoteur);
      for (const m of [...(ec.heure || []), ...(ec.jour || [])]) {
        mouvements.set(String(m.id), m);
      }
    } catch {}
  }

  const calculeA = Date.now();
  const contrat = formaterPlanContrat(planMoteur, {
    calculeA,
    declencheur,
    srcTaches: ctx.srcTaches,
    srcAgenda: ctx.srcAgenda,
    horairesListe: ctx.horairesListe,
    tachesEntree: ctx.entree.taches,
    mouvements,
  });

  enregistrerPlanStocke({
    calculeA,
    declencheur,
    empreinte: ctx.empreinte,
    plan: contrat,
  });

  return contrat;
}

/**
 * Retourne le plan courant : sert immédiatement le dernier plan si son empreinte
 * d'entrée n'a pas changé, qu'il a moins de 10 min et date du même jour ; sinon recalcule.
 */
export async function planCourant({ declencheur = "lecture", forcer = false, maintenant = Date.now(), tz = TZ } = {}) {
  if (forcer) return recalculer(declencheur, { maintenant, tz });
  const ctx = await construireEntreePlan({ maintenant, tz });
  const der = ctx.dernier;
  if (
    der &&
    der.empreinte === ctx.empreinte &&
    maintenant - der.calculeA < FRAICHEUR_PLAN_MS &&
    jourLocalDe(der.calculeA, tz) === jourLocalDe(maintenant, tz)
  ) {
    return {
      ...der.plan,
      calculeA: der.calculeA,
      declencheur: der.declencheur,
      sourceTaches: ctx.srcTaches,
      sourceAgenda: ctx.srcAgenda,
      horairesNommes: ctx.horairesListe,
      statsCalibration: statsCalibration(),
    };
  }
  return recalculer(declencheur, { maintenant, tz });
}

export function placementsCourantsMap() {
  const der = dernierPlanStocke();
  const m = new Map();
  for (const p of der?.plan?.placements || []) {
    m.set(String(p.id), p);
  }
  return m;
}

// Enregistrement auprès de `lib/sources.js` pour servir les tâches en mode `"remy"`
async function enrichirTachesModeRemy({ forcerRecalcul = false, maintenant = Date.now() } = {}) {
  const plan = await planCourant({ forcer: forcerRecalcul, maintenant });
  return AssemblerTachesDepuisPlan(plan, maintenant);
}

enrichirTachesModeRemy.synchrone = ({ maintenant = Date.now() } = {}) => {
  const der = dernierPlanStocke();
  return AssemblerTachesDepuisPlan(der?.plan || null, maintenant);
};

function AssemblerTachesDepuisPlan(plan, maintenant = Date.now()) {
  const lignes = listerTachesBrutes({ ouvertesSeulement: true, maintenant });
  const projetsMap = new Map(listerProjetsRemy({ inclureArchives: true }).map((p) => [p.id, p]));
  const parPlacement = new Map((plan?.placements || []).map((p) => [String(p.id), p]));
  const parNonPlacee = new Map((plan?.nonPlacees || plan?.nonPlaces || []).map((n) => [String(n.id), n]));

  return lignes.map((t) => {
    const p = parPlacement.get(String(t.id)) || null;
    const np = p ? null : parNonPlacee.get(String(t.id)) || null;
    const m = versMotion(t, {
      placement: p,
      nonPlacee: np,
      explication: plan?.explications?.[t.id] || null,
      projetsMap,
      maintenant,
    });
    // Conserver le texte `pourquoi` déjà enrichi du plan (avec l'éventuel déclencheur de déplacement)
    if (p?.pourquoi) m.pourquoi = p.pourquoi;
    else if (np?.pourquoi) m.pourquoi = np.pourquoi;
    return m;
  });
}

_enregistrerEnrichisseurPlan(enrichirTachesModeRemy);

// ============================================================================
// 4. SIMULATION AVANT / APRÈS SANS ÉCRITURE (`POST /api/plan/simuler`)
// ============================================================================

function lireMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  if (typeof v === "string" && v.trim()) {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

export async function simulerPlan(corps = {}, { maintenant = Date.now(), tz = TZ, signal = null } = {}) {
  const ctx = await construireEntreePlan({ maintenant, tz });
  const action = String(corps.action || "modifier").toLowerCase();
  const tacheId = corps.tacheId ? String(corps.tacheId) : null;
  const parId = new Map(ctx.entree.taches.map((t) => [String(t.id), t]));

  const changement = {};
  let chevauchementRdvFixe = false;

  if (action === "prolonger" && tacheId) {
    const t = parId.get(tacheId);
    if (!t) throw Object.assign(new Error(`Tâche introuvable : ${tacheId}`), { statut: 404 });
    const ajout = Math.max(1, Math.round(Number(corps.minutes) || 15));
    const nouvelleDuree = (t.duree || 30) + ajout;
    changement.modifier = [
      {
        id: tacheId,
        duree: nouvelleDuree,
        ...(t.epingle?.debut ? { epingle: { debut: t.epingle.debut, fin: t.epingle.debut + nouvelleDuree * MIN } } : {}),
      },
    ];
  } else if ((action === "duree" || action === "redimensionner") && tacheId) {
    const t = parId.get(tacheId);
    if (!t) throw Object.assign(new Error(`Tâche introuvable : ${tacheId}`), { statut: 404 });
    const nouvelleDuree = Math.max(5, Math.round(Number(corps.minutes ?? corps.dureeMin ?? corps.duree) || 30));
    changement.modifier = [
      {
        id: tacheId,
        duree: nouvelleDuree,
        ...(t.epingle?.debut ? { epingle: { debut: t.epingle.debut, fin: t.epingle.debut + nouvelleDuree * MIN } } : {}),
      },
    ];
  } else if ((action === "deplacer" || action === "epingler") && tacheId) {
    const t = parId.get(tacheId);
    if (!t) throw Object.assign(new Error(`Tâche introuvable : ${tacheId}`), { statut: 404 });
    const deb = lireMs(corps.debut) ?? maintenant;
    const fin = lireMs(corps.fin) ?? deb + (Number(corps.minutes) || t.duree || 30) * MIN;
    chevauchementRdvFixe = (ctx.entree.occupe || []).some((o) => deb < o.fin && fin > o.debut);
    changement.modifier = [{ id: tacheId, epingle: { debut: deb, fin } }];
  } else if (action === "pas-maintenant" && tacheId) {
    const t = parId.get(tacheId);
    if (!t) throw Object.assign(new Error(`Tâche introuvable : ${tacheId}`), { statut: 404 });
    const pAct = ctx.dernier?.plan?.placements?.find((p) => String(p.id) === tacheId);
    const libreA = lireMs(corps.debut) ?? (pAct ? pAct.fin + 15 * MIN : maintenant + 60 * MIN);
    changement.modifier = [{ id: tacheId, libreA, epingle: null }];
  } else if (action === "retirer" && tacheId) {
    if (!parId.has(tacheId)) throw Object.assign(new Error(`Tâche introuvable : ${tacheId}`), { statut: 404 });
    changement.retirer = [tacheId];
  } else if (corps.evenement || action === "ajouter-evenement" || action === "ajouter-rdv" || (!tacheId && !corps.tache && corps.debut)) {
    const ev = corps.evenement || corps;
    const deb = lireMs(ev.debut);
    const fin = lireMs(ev.fin) ?? (deb ? deb + (Number(ev.minutes || ev.duree) || 60) * MIN : null);
    if (!deb || !fin || fin <= deb) throw Object.assign(new Error("Créneau d'événement invalide (debut/fin attendus)"), { statut: 400 });
    changement.occupe = [{ debut: deb, fin }];
  } else if (corps.tache || action === "ajouter-tache" || action === "ajouter") {
    const tb = corps.tache || corps;
    const idSim = tb.id && !parId.has(String(tb.id)) ? String(tb.id) : `sim-ajout-${Date.now()}`;
    changement.ajouter = [
      {
        id: idSim,
        titre: String(tb.titre || tb.nom || "Nouvelle tâche").slice(0, 200),
        duree: Number(tb.dureeMin ?? tb.duree ?? corps.minutes ?? 45) || 45,
        priorite: tb.priorite || "MEDIUM",
        echeance: lireMs(tb.echeance),
        echeanceType: tb.echeanceType || tb.echeance_type || "souple",
        horaire: resoudreIdHoraire(tb.horaire, ctx.horairesListe) || null,
      },
    ];
  } else if (tacheId) {
    const t = parId.get(tacheId);
    if (!t) throw Object.assign(new Error(`Tâche introuvable : ${tacheId}`), { statut: 404 });
    const mod = { id: tacheId };
    if (corps.minutes !== undefined) mod.duree = Math.max(5, Math.round(Number(corps.minutes)));
    if (corps.horaire !== undefined) mod.horaire = resoudreIdHoraire(corps.horaire, ctx.horairesListe) || null;
    if (corps.priorite !== undefined) mod.priorite = String(corps.priorite).toUpperCase();
    if (corps.echeance !== undefined) mod.echeance = lireMs(corps.echeance);
    if (corps.echeanceType !== undefined) mod.echeanceType = corps.echeanceType;
    if (corps.debut !== undefined) {
      const deb = lireMs(corps.debut);
      const fin = lireMs(corps.fin) ?? deb + (mod.duree || t.duree || 30) * MIN;
      mod.epingle = { debut: deb, fin };
    }
    changement.modifier = [mod];
  } else {
    throw Object.assign(new Error("Simulation invalide : précise `action` et `tacheId`, `tache` ou `evenement`."), { statut: 400 });
  }

  const cleRemplacement = corps.cleClient ? `sim:${corps.cleClient}` : null;
  const sim = await appelerWorker(
    "simuler",
    { entree: ctx.entree, changement },
    { cleRemplacement, signal },
  );

  const ec = sim.ecart || {};
  const deplaces = [
    ...(ec.heure || []).map((m) => ({ ...m, changeJour: false })),
    ...(ec.jour || []).map((m) => ({ ...m, changeJour: true })),
  ].sort((a, b) => a.avant.debut - b.avant.debut);

  const risquesNouveaux = [
    ...(ec.enRetard || []).map((b) => ({ id: b.id, titre: b.titre, avantEtat: b.avant?.etat || "tient", etat: "casse" })),
    ...(ec.nonPlacees || []).map((b) => ({ id: b.id, titre: b.titre, avantEtat: b.avant?.etat || "tient", etat: b.apres?.etat || "non-placee" })),
    ...(ec.justes || []).map((b) => ({ id: b.id, titre: b.titre, avantEtat: b.avant?.etat || "tient", etat: "juste" })),
  ];

  // Vérifier spécifiquement si toutes les échéances FERMES tiennent après la simulation
  const fermesIds = new Set(
    ctx.entree.taches
      .filter((t) => String(t.echeanceType || "").toLowerCase() === "ferme" || String(t.echeanceType || "").toLowerCase() === "hard")
      .map((t) => String(t.id)),
  );
  for (const a of changement.ajouter || []) {
    if (String(a.echeanceType || "").toLowerCase() === "ferme") fermesIds.add(String(a.id));
  }
  const fermesCasseesApres = [
    ...(sim.plan?.placements || []).filter((p) => fermesIds.has(String(p.id)) && (p.etat === "casse" || p.tenue === false)),
    ...(sim.plan?.nonPlaces || []).filter((n) => fermesIds.has(String(n.id)) && n.etat === "casse"),
  ];
  const tientEcheancesFermes = fermesCasseesApres.length === 0 && !chevauchementRdvFixe;

  let resume;
  if (chevauchementRdvFixe) {
    resume = "Attention : ce créneau recouvre un rendez-vous fixe de ton agenda.";
  } else if (!tientEcheancesFermes) {
    resume = `Attention : « ${fermesCasseesApres[0].titre} » ne tiendrait plus son échéance ferme.`;
  } else if (risquesNouveaux.some((r) => r.etat === "casse")) {
    const cassee = risquesNouveaux.find((r) => r.etat === "casse");
    resume = `Décale ${deplaces.length || 1} tâche(s) et met « ${cassee.titre} » en retard (échéance souple).`;
  } else if (!deplaces.length) {
    resume = "Aucun autre bloc ne bouge : toutes tes échéances tiennent.";
  } else if (deplaces.length === 1) {
    resume = `Décale uniquement « ${deplaces[0].titre} » (${deplaces[0].decalageMin > 0 ? `+${deplaces[0].decalageMin}` : deplaces[0].decalageMin} min), sans casser d'échéance.`;
  } else {
    resume = `Décale ${deplaces.length} tâches (dont « ${deplaces[0].titre} »), toutes les échéances fermes tiennent.`;
  }

  return {
    ok: true,
    tient: Boolean(sim.tient) && !chevauchementRdvFixe,
    avantApres: {
      deplaces,
      risquesNouveaux,
      tientEcheancesFermes,
      chevauchementRdvFixe,
      resume,
    },
    ajoutees: sim.ajoutees || [],
  };
}

// ============================================================================
// 5. « COMMENT FAIRE PASSER ÇA PLUS TÔT ? » (`GET /api/taches/:id/passer-plus-tot`)
// ============================================================================

function traduireGesteEnPiste(essai, tacheCible, actuelDebut, titresMap) {
  const g = essai.geste;
  const gainMin = actuelDebut && essai.debut
    ? Math.max(0, Math.round((actuelDebut - essai.debut) / MIN))
    : essai.debut
      ? 60
      : 0;

  let code = g.type;
  let libelle = "";
  let actionProposee = null;

  switch (g.type) {
    case "pasAvant":
      code = "lever-pas-avant";
      libelle = "Autoriser à démarrer dès aujourd'hui (lever le « pas avant »)";
      actionProposee = {
        type: "modifier_tache",
        methode: "POST",
        route: "/api/motion/apply",
        actions: [{ type: "modifier", id: g.id, nom: tacheCible.titre, pas_avant: null }],
      };
      break;
    case "priorite": {
      const surAutre = String(g.id) !== String(tacheCible.id);
      const nomVis = titresMap.get(String(g.id)) || g.id;
      code = surAutre ? `priorite-bloquante-${g.valeur.toLowerCase()}` : `priorite-${g.valeur.toLowerCase()}`;
      libelle = surAutre
        ? `Passer sa bloquante « ${nomVis} » en priorité ${g.valeur === "ASAP" ? "urgente (ASAP)" : "haute"}`
        : `Passer cette tâche en priorité ${g.valeur === "ASAP" ? "urgente (ASAP)" : "haute"}`;
      actionProposee = {
        type: "modifier_tache",
        methode: "POST",
        route: "/api/motion/apply",
        actions: [{ type: "modifier", id: g.id, nom: nomVis, priorite: g.valeur }],
      };
      break;
    }
    case "ferme":
      code = "echeance-ferme";
      libelle = "Marquer son échéance comme ferme (autorise jusqu'à 20 h si nécessaire)";
      actionProposee = {
        type: "place",
        methode: "PUT",
        route: `/api/taches/${encodeURIComponent(g.id)}/place`,
        corps: { echeanceType: "ferme", heuresSup: true },
      };
      break;
    case "couper":
      code = "decouper-morceaux";
      libelle = `Autoriser le découpage en créneaux de ${g.morceauMin} min pour se glisser plus tôt`;
      actionProposee = {
        type: "modifier_tache",
        methode: "POST",
        route: "/api/motion/apply",
        actions: [{ type: "modifier", id: g.id, nom: tacheCible.titre, morceau_min: g.morceauMin }],
      };
      break;
    case "apres": {
      const nomReculee = titresMap.get(String(g.id)) || g.id;
      code = "passer-devant";
      libelle = `Faire passer avant « ${nomReculee} »`;
      actionProposee = {
        type: "dependance",
        methode: "PUT",
        route: `/api/taches/${encodeURIComponent(g.id)}/etat`,
        corps: { bloqueePar: [String(g.attend)] },
      };
      break;
    }
    default:
      libelle = `Ajuster (${g.type})`;
  }

  if (essai.cassees?.length) {
    libelle += ` (attention : retarde ${essai.cassees.length} échéance${essai.cassees.length > 1 ? "s" : ""})`;
  }

  return {
    code,
    libelle,
    gainMin,
    bon: Boolean(essai.bon),
    nouveauDebut: essai.debut ?? null,
    nouvelleFin: essai.fin ?? null,
    horsHoraires: Boolean(essai.horsHoraires),
    actionProposee,
  };
}

export async function passerPlusTot(idBrut, { finAvant = null, maintenant = Date.now(), tz = TZ } = {}) {
  const id = String(idBrut || "").trim();
  const ctx = await construireEntreePlan({ maintenant, tz });
  const tacheCible = ctx.entree.taches.find((t) => String(t.id) === id);
  if (!tacheCible) throw Object.assign(new Error(`Tâche introuvable : ${id}`), { statut: 404 });

  const planBase = await appelerWorker("planifier", { entree: ctx.entree });
  const pActuel = (planBase.placements || []).find((p) => String(p.id) === id) || null;
  const actuelDebut = pActuel?.debut ?? null;

  // Si la tâche passe déjà son échéance (ou n'en a pas), viser de finir avant son créneau actuel pour la faire avancer !
  let objectifCible = finAvant ? lireMs(finAvant) : null;
  if (!objectifCible) {
    if (pActuel && (!tacheCible.echeance || pActuel.fin <= tacheCible.echeance)) {
      objectifCible = pActuel.fin - 15 * MIN;
    } else {
      objectifCible = tacheCible.echeance || (actuelDebut ? actuelDebut : maintenant + 4 * 3600_000);
    }
  }

  const rep = await appelerWorker("quePourPasser", {
    entree: ctx.entree,
    id,
    finAvant: objectifCible,
    max: 8,
    planBase,
  });

  const titresMap = new Map(ctx.entree.taches.map((t) => [String(t.id), t.titre]));
  const pistes = (rep.gestes || [])
    .filter((g) => g.passe || (actuelDebut && g.debut && g.debut < actuelDebut))
    .slice(0, 5)
    .map((g) => traduireGesteEnPiste(g, tacheCible, actuelDebut, titresMap));

  // Toujours proposer l'épinglage manuel au prochain créneau libre si aucune piste automatique ne suffit
  if (!pistes.length && tacheCible.duree) {
    const prochain = Math.ceil((maintenant + 5 * MIN) / (15 * MIN)) * (15 * MIN);
    if (!actuelDebut || prochain < actuelDebut) {
      pistes.push({
        code: "epingler-maintenant",
        libelle: "Épingler directement au prochain créneau aujourd'hui",
        gainMin: actuelDebut ? Math.max(0, Math.round((actuelDebut - prochain) / MIN)) : 60,
        bon: true,
        nouveauDebut: prochain,
        nouvelleFin: prochain + tacheCible.duree * MIN,
        horsHoraires: false,
        actionProposee: {
          type: "place",
          methode: "PUT",
          route: `/api/taches/${encodeURIComponent(id)}/place`,
          corps: { epingle: { debut: prochain, fin: prochain + tacheCible.duree * MIN } },
        },
      });
    }
  }

  return {
    id,
    actuelDebut,
    impossible: rep.impossible || null,
    pistes,
  };
}

// ============================================================================
// 6. « SOULAGER MA SEMAINE » (`GET/POST /api/plan/soulager`)
// ============================================================================

export async function soulagerSemaine({ maintenant = Date.now(), tz = TZ } = {}) {
  const ctx = await construireEntreePlan({ maintenant, tz });
  const { base, soulager: rep, heuresSup } = await appelerWorker("soulager", {
    entree: ctx.entree,
    max: 40,
  });

  const parId = new Map(ctx.entree.taches.map((t) => [String(t.id), t]));
  const fenetresManque = (base.charge || []).flatMap((c) => c.fenetres || []);
  const joursManque = (base.charge || []).flatMap((c) => c.jours || []).map((j) => j.manqueMin || 0);
  const manqueCalcule = Math.max(0, ...fenetresManque.map((f) => f.manqueMin || 0), ...joursManque);

  const nonPlaceesDues = (base.nonPlaces || []).filter(
    (n) => n.genre === "ne-rentre-pas" || n.etat === "casse" || (n.genre === "attente" && n.echeance && n.echeance < maintenant + JOUR_MS),
  );
  const casseesCount = (rep.enRetard || []).length + nonPlaceesDues.length;
  const surcharge = casseesCount > 0 || manqueCalcule > 0;
  const manqueMin = manqueCalcule > 0
    ? manqueCalcule
    : casseesCount > 0
      ? Math.max(
          30,
          (base.placements || [])
            .filter((p) => p.etat === "casse" && Number.isFinite(p.retardMin))
            .reduce((s, p) => s + (p.retardMin || 30), 0) ||
            nonPlaceesDues.reduce((s, n) => s + (parId.get(String(n.id))?.duree || 60), 0),
        )
      : 0;

  // Vieilles tâches en retard > 6 j (issues de `base.aTrancher` de cadence-moteur + retards calendaires > 6 j)
  const vuesVieilles = new Set();
  const vieillesTaches = [];
  for (const at of base.aTrancher || []) {
    const t = parId.get(String(at.id));
    if (!t || vuesVieilles.has(String(at.id))) continue;
    vuesVieilles.add(String(at.id));
    vieillesTaches.push({
      id: String(at.id),
      titre: t.titre,
      projet: t.projet || null,
      dureeMin: t.duree || null,
      retardJours: at.retardJ,
      echeance: t.echeance || null,
    });
  }
  for (const t of ctx.entree.taches) {
    if (vuesVieilles.has(String(t.id))) continue;
    if (Number.isFinite(t.echeance) && maintenant - t.echeance > 6 * JOUR_MS) {
      vuesVieilles.add(String(t.id));
      vieillesTaches.push({
        id: String(t.id),
        titre: t.titre,
        projet: t.projet || null,
        dureeMin: t.duree || null,
        retardJours: Math.round(((maintenant - t.echeance) / JOUR_MS) * 10) / 10,
        echeance: t.echeance,
      });
    }
  }

  const lundiProchain = ajouterJoursISO(jourLocalDe(maintenant + 7 * JOUR_MS, tz), 0);
  const lundiProchain18h = new Date(`${lundiProchain}T17:00:00Z`).toISOString();
  const scenarios = [];

  // Scénario A : Étirer ponctuellement (heures sup ciblées) pour sauver les échéances fermes
  if (surcharge) {
    const meilleureHs = heuresSup?.[0] || null;
    const fermesEnDanger = ctx.entree.taches.filter(
      (t) =>
        (t.echeanceType === "ferme" || t.echeanceType === "hard") &&
        ((rep.enRetard || []).includes(String(t.id)) || nonPlaceesDues.some((n) => String(n.id) === String(t.id))),
    );
    if (meilleureHs || fermesEnDanger.length) {
      const cibles = fermesEnDanger.length ? fermesEnDanger.slice(0, 3) : ctx.entree.taches.slice(0, 2);
      scenarios.push({
        id: "scenario-a-heures-sup",
        etiquette: "A",
        titre: meilleureHs
          ? `Ouvrir ${meilleureHs.minutes} min le ${meilleureHs.jour} (${meilleureHs.plage.des}–${meilleureHs.plage.jusqua})`
          : "Autoriser un débordement ponctuel jusqu'à 20 h sur les échéances fermes",
        description: meilleureHs
          ? `Élargit uniquement le ${meilleureHs.moment} du ${meilleureHs.jour} pour absorber le dépassement sans repousser tes livrables.`
          : "Autorise uniquement les tâches à échéance ferme menacées à déborder jusqu'à 20 h, sans toucher à tes soirées proches.",
        effets: meilleureHs
          ? [`Sauve ${meilleureHs.sauve} échéance(s) ferme(s)`, `+${meilleureHs.minutes} min hors horaires habituels`]
          : cibles.map((c) => `Autorise les heures sup sur « ${c.titre} »`),
        actions: cibles.map((c) => ({
          type: "place",
          id: String(c.id),
          nom: c.titre,
          heuresSup: true,
        })),
      });
    }
  }

  // Scénario B : Reporter les tâches souples qui bloquent le passage (via `soulager`)
  if (rep.soulagements?.length) {
    const top = rep.soulagements.slice(0, 3);
    const sauveesTitres = [...new Set(top.flatMap((s) => s.sauvees))].map((id) => parId.get(String(id))?.titre || id);
    scenarios.push({
      id: "scenario-b-reporter-souples",
      etiquette: scenarios.length === 0 ? "A" : "B",
      titre: top.length === 1
        ? `Reporter « ${top[0].titre} » à la semaine prochaine`
        : `Reporter ${top.length} tâches souples à la semaine prochaine`,
      description: `Libère ${top.reduce((s, x) => s + (x.duree || 30), 0)} min tout de suite pour faire passer les engagements critiques dans tes horaires normaux.`,
      effets: [
        ...(sauveesTitres.length ? [`Sauve : ${sauveesTitres.slice(0, 3).join(", ")}`] : []),
        `Réduit le retard cumulé de ${Math.round(top.reduce((s, x) => s + (x.retardEnMoinsMin || 0), 0))} min`,
      ],
      actions: top.map((s) => ({
        type: "modifier",
        id: String(s.id),
        nom: s.titre,
        pas_avant: lundiProchain,
        echeance: lundiProchain18h,
      })),
    });
  } else if (surcharge) {
    // Surcharge 100 % fermes ou sans candidat unitaire suffisant : proposer de desserrer les moins prioritaires
    const flexibles = ctx.entree.taches
      .filter((t) => !t.epingle && t.priorite !== "ASAP")
      .sort((a, b) => (b.duree || 0) - (a.duree || 0))
      .slice(0, 3);
    if (flexibles.length) {
      scenarios.push({
        id: "scenario-b-decaler-secondaires",
        etiquette: scenarios.length === 0 ? "A" : "B",
        titre: `Décaler ${flexibles.length} tâche(s) haute/moyenne à lundi prochain`,
        description: `Dégage ${flexibles.reduce((s, x) => s + (x.duree || 30), 0)} min pour absorber la surcharge sans toucher aux urgences ASAP.`,
        effets: flexibles.map((f) => `Décale « ${f.titre} » (${f.duree || 30} min) → ${lundiProchain}`),
        actions: flexibles.map((f) => ({
          type: "modifier",
          id: String(f.id),
          nom: f.titre,
          pas_avant: lundiProchain,
          echeance: lundiProchain18h,
          echeance_type: "souple",
        })),
      });
    }
  }

  // Scénario C : Purger / mettre en sommeil les vieilles tâches (> 6 j) ou alléger le bas de pile
  if (vieillesTaches.length > 0 || surcharge) {
    const ciblesC = vieillesTaches.length
      ? vieillesTaches.slice(0, 4)
      : ctx.entree.taches
          .filter((t) => t.echeanceType !== "ferme" && (t.priorite === "LOW" || t.priorite === "MEDIUM"))
          .slice(-3)
          .map((t) => ({ id: String(t.id), titre: t.titre, dureeMin: t.duree || 30 }));

    if (ciblesC.length) {
      const etiq = scenarios.length === 0 ? "A" : scenarios.length === 1 ? "B" : "C";
      scenarios.push({
        id: "scenario-c-alléger-arriere",
        etiquette: etiq,
        titre: vieillesTaches.length
          ? `Sortir ${ciblesC.length} vieille(s) tâche(s) en retard (> 6 j) vers lundi prochain`
          : `Alléger la fin de semaine (${ciblesC.length} tâche(s) souples)`,
        description: vieillesTaches.length
          ? "Ces tâches traînent depuis plus d'une semaine et brouillent la visibilité : les reprogrammer proprement nettoie ta journée."
          : "Protège ta marge de récupération en reportant les tâches souples non urgentes.",
        effets: ciblesC.map((v) => `Reprogramme « ${v.titre} »`),
        actions: ciblesC.map((v) => ({
          type: "modifier",
          id: String(v.id),
          nom: v.titre,
          pas_avant: lundiProchain,
          echeance: lundiProchain18h,
          echeance_type: "souple",
        })),
      });
    }
  }

  return {
    surcharge,
    manqueMin: Math.round(manqueMin),
    enRetardCount: casseesCount,
    scenarios: scenarios.slice(0, 3),
    vieillesTaches,
  };
}
