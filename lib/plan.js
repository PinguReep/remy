// Chef d'orchestre du plan de Rémy (`cadence-moteur` sur 2 voies de `worker_threads` dédiées).
//
// Garanties :
//   1. Zéro gel de la boucle HTTP et zéro blocage croisé :
//      - Voie interactive (`planifier`, `simuler`) réservée aux gestes temps réel (< 400 ms) ;
//      - Voie analytique (`quePourPasser`, `soulager`) isolée dans son propre worker ;
//   2. File d'attente par voie avec coalescence des recalculs intermédiaires et annulation
//      des simulations obsolètes (`AbortSignal` / clé de remplacement) ;
//   3. `worker.unref()` au repos pour ne jamais retenir la sortie du processus
//      Node ou des tests, `worker.ref()` pendant un calcul ;
//   4. Cache SQLite dans `plans` (50 derniers gardés) + cache mémoire de `soulagerSemaine`
//      indexé par empreinte d'entrée.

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
// 1. DEUX VOIES DE WORKERS DÉDIÉS : INTERACTIF vs ANALYTIQUE
// ============================================================================

const OPS_INTERACTIFS = new Set(["planifier", "simuler"]);
let seqMessage = 0;

function creerVoieWorker(nomVoie) {
  const voie = {
    nom: nomVoie,
    workerInstance: null,
    enVol: null,
    fileAttente: [],
  };

  function assurer() {
    if (voie.workerInstance) return voie.workerInstance;
    const w = new Worker(new URL("./plan-worker.js", import.meta.url));
    w.unref();

    w.on("message", (msg) => {
      if (!voie.enVol || msg?.id !== voie.enVol.id) return;
      const courant = voie.enVol;
      voie.enVol = null;
      pomper();
      if (msg.ok) courant.resolve(msg.resultat);
      else {
        const err = new Error(msg.erreur?.message || `Erreur plan-worker (${nomVoie})`);
        err.name = msg.erreur?.name || "Error";
        courant.reject(err);
      }
    });

    w.on("error", (err) => {
      const courant = voie.enVol;
      voie.enVol = null;
      voie.workerInstance = null;
      if (courant) courant.reject(err);
      pomper();
    });

    w.on("exit", (code) => {
      if (voie.workerInstance === w) voie.workerInstance = null;
      if (voie.enVol) {
        const courant = voie.enVol;
        voie.enVol = null;
        courant.reject(new Error(`plan-worker (${nomVoie}) arrêté (code ${code})`));
      }
      if (voie.fileAttente.length) pomper();
    });

    voie.workerInstance = w;
    return w;
  }

  function pomper() {
    if (voie.enVol) return;
    while (voie.fileAttente.length) {
      const suivant = voie.fileAttente.shift();
      if (suivant.signal?.aborted) {
        suivant.reject(Object.assign(new Error("Calcul annulé (requête abandonnée)"), { code: "ANNULE" }));
        continue;
      }
      const w = assurer();
      w.ref();
      voie.enVol = suivant;
      w.postMessage({ id: suivant.id, op: suivant.op, payload: suivant.payload });
      return;
    }
    voie.workerInstance?.unref();
  }

  function appeler(op, payload, { cleRemplacement = null, signal = null } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(Object.assign(new Error("Calcul annulé"), { code: "ANNULE" }));
        return;
      }
      if (cleRemplacement) {
        for (let i = voie.fileAttente.length - 1; i >= 0; i--) {
          if (voie.fileAttente[i].cleRemplacement === cleRemplacement) {
            const obsolete = voie.fileAttente.splice(i, 1)[0];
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
            const idx = voie.fileAttente.indexOf(item);
            if (idx >= 0) {
              voie.fileAttente.splice(idx, 1);
              item.reject(Object.assign(new Error("Calcul annulé"), { code: "ANNULE" }));
            }
          },
          { once: true },
        );
      }
      voie.fileAttente.push(item);
      pomper();
    });
  }

  async function arreter() {
    while (voie.fileAttente.length) {
      const x = voie.fileAttente.shift();
      x.reject(new Error("Arrêt du worker"));
    }
    if (voie.workerInstance) {
      const w = voie.workerInstance;
      voie.workerInstance = null;
      await w.terminate().catch(() => {});
    }
  }

  voie.appeler = appeler;
  voie.arreter = arreter;
  return voie;
}

const voieInteractive = creerVoieWorker("interactif");
const voieAnalytique = creerVoieWorker("analytique");

export function appelerWorker(op, payload, options = {}) {
  const voie = OPS_INTERACTIFS.has(op) ? voieInteractive : voieAnalytique;
  return voie.appeler(op, payload, options);
}

export function _etatWorkers() {
  return {
    interactif: {
      actif: Boolean(voieInteractive.workerInstance),
      enVol: voieInteractive.enVol?.op || null,
      enAttente: voieInteractive.fileAttente.length,
    },
    analytique: {
      actif: Boolean(voieAnalytique.workerInstance),
      enVol: voieAnalytique.enVol?.op || null,
      enAttente: voieAnalytique.fileAttente.length,
    },
  };
}

const cacheSoulager = new Map(); // cle -> { ts, valeur }

export function invaliderCacheSoulager() {
  cacheSoulager.clear();
}

export async function arreterPlanWorker() {
  cacheSoulager.clear();
  await Promise.all([voieInteractive.arreter(), voieAnalytique.arreter()]);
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

function construireHumaniseurTitres(tachesEntree = [], planBrut = null) {
  const titresParId = new Map();
  for (const t of tachesEntree || []) {
    if (t?.id && t?.titre) titresParId.set(String(t.id), String(t.titre));
  }
  for (const p of planBrut?.placements || []) {
    if (p?.id && p?.titre && !titresParId.has(String(p.id))) titresParId.set(String(p.id), String(p.titre));
  }
  for (const n of planBrut?.nonPlaces || []) {
    if (n?.id && n?.titre && !titresParId.has(String(n.id))) titresParId.set(String(n.id), String(n.titre));
  }

  const humaniser = (s) => {
    if (typeof s !== "string" || !s) return s;
    let out = s.replace(/«\s*([^»]+?)\s*»/g, (tout, dedans) => {
      const cle = dedans.trim();
      return titresParId.has(cle) ? `« ${titresParId.get(cle)} »` : tout;
    });
    out = out.replace(/\bremy-[A-Za-z0-9_.\-~]+\b/g, (id) => titresParId.get(id) || id);
    return out;
  };

  return { titresParId, humaniser };
}

export function formaterPlanContrat(
  planBrut,
  {
    calculeA,
    declencheur,
    srcTaches,
    srcAgenda,
    horairesListe,
    tachesEntree = [],
    occupe = [],
    mouvements = new Map(),
  },
) {
  const parIdEntree = new Map((tachesEntree || []).map((t) => [String(t.id), t]));
  const { titresParId, humaniser } = construireHumaniseurTitres(tachesEntree, planBrut);

  const placements = (planBrut?.placements || []).map((p) => {
    const te = parIdEntree.get(String(p.id));
    const morceaux = Array.isArray(p.morceaux) && p.morceaux.length ? p.morceaux : [{ debut: p.debut, fin: p.fin }];
    const mouv = mouvements.get(String(p.id));
    const code = p.raisons?.[0]?.code || p.regle || "rien";
    const estEpingleSam = Boolean(te?.epingle && code === "epinglee");
    let texte = humaniser(estEpingleSam ? "Tu l'as placée ici." : p.raison || "Placée au premier créneau libre.");
    const details = (Array.isArray(p.details) ? p.details : []).map(humaniser);
    const decalageMin = mouv?.avant ? Math.round(((p.debut ?? 0) - (mouv.avant.debut ?? 0)) / MIN) : 0;

    // Ne jamais annoncer « Déplacée de … » quand le début n'a pas bougé (0 min) !
    if (mouv?.avant && declencheur && declencheur !== "lecture" && Math.abs(decalageMin) >= 1) {
      const hAvant = new Intl.DateTimeFormat("fr-FR", {
        timeZone: planBrut?.tz || TZ,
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

    const conflits = Array.isArray(p.conflits)
      ? p.conflits.map((c) => ({ ...c, ...(c?.texte ? { texte: humaniser(c.texte) } : {}) }))
      : undefined;

    return {
      ...p,
      ...(conflits ? { conflits } : {}),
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
        texte: humaniser(n.raison || "Non placée."),
        details: (planBrut?.explications?.[n.id]?.lignes?.slice(1) || []).map(humaniser),
      },
    };
  });

  const risques = (planBrut?.risques || []).map((r) => ({
    ...r,
    titre: r.titre || titresParId.get(String(r.id)) || null,
    texte: humaniser(r.texte),
  }));

  // Signaler explicitement dans `risques` toute tâche épinglée qui chevauche un RDV fixe occupé
  for (const p of placements) {
    const te = parIdEntree.get(String(p.id));
    if (!te?.epingle && !p.epingle) continue;
    const conflitRdvMoteur = Array.isArray(p.conflits) ? p.conflits.find((c) => c?.code === "rendez-vous") : null;
    const chevaucheOccupe =
      Boolean(conflitRdvMoteur) ||
      (p.chunks || []).some((m) =>
        (occupe || []).some((o) => Number.isFinite(o?.debut) && Number.isFinite(o?.fin) && m.debut < o.fin && m.fin > o.debut),
      );
    if (
      chevaucheOccupe &&
      !risques.some((r) => String(r.id) === String(p.id) && (r.code === "rendez-vous" || r.code === "chevauchement-rdv"))
    ) {
      const titreHumain = te?.titre || p.titre || titresParId.get(String(p.id)) || String(p.id);
      risques.unshift({
        code: "rendez-vous",
        gravite: "erreur",
        id: String(p.id),
        titre: titreHumain,
        champ: "epingle",
        valeur: { debut: p.debut, fin: p.fin },
        texte: conflitRdvMoteur?.texte
          ? humaniser(conflitRdvMoteur.texte)
          : `Tâche « ${titreHumain} » : épinglée sur un rendez-vous fixe occupé.`,
      });
    }
  }

  return {
    calculeA,
    declencheur: declencheur || "lecture",
    tz: planBrut?.tz || TZ,
    horizon: planBrut?.horizon || null,
    attentes: planBrut?.attentes || {},
    parametres: planBrut?.parametres || null,
    sourceTaches: srcTaches,
    sourceAgenda: srcAgenda,
    horairesNommes: horairesListe,
    placements,
    nonPlacees,
    nonPlaces: nonPlacees,
    charge: planBrut?.charge || [],
    risques,
    aTrancher: planBrut?.aTrancher || [],
    explications: planBrut?.explications || {},
    statsCalibration: statsCalibration(),
  };
}

let recalculEnCours = null;
let recalculSuivantDeclencheur = null;
let recalculSuivantPromesse = null;

/**
 * Recalcule le plan dans le `worker_thread` interactif dédié.
 * Si plusieurs écritures déclenchent un recalcul simultanément, les demandes
 * pendantes fusionnent en UN SEUL recalcul frais qui part dès la fin du courant.
 */
export async function recalculer(declencheur = "recalcul", { maintenant = Date.now(), tz = TZ } = {}) {
  invaliderCacheSoulager();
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
    occupe: ctx.entree.occupe,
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
      chevauchementRdvFixe = (ctx.entree.occupe || []).some((o) => deb < o.fin && fin > o.debut);
      mod.epingle = { debut: deb, fin };
    }
    changement.modifier = [mod];
  } else {
    throw Object.assign(new Error("Simulation invalide : précise `action` et `tacheId`, `tache` ou `evenement`."), { statut: 400 });
  }

  const cleRemplacement = corps.cleClient ? `sim:${corps.cleClient}` : null;
  const planActuel =
    ctx.dernier?.empreinte === ctx.empreinte && Array.isArray(ctx.dernier?.plan?.placements)
      ? ctx.dernier.plan
      : null;

  const sim = await appelerWorker(
    "simuler",
    { entree: ctx.entree, changement, planActuel, rechercheMax: 100 },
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

export const simulerChangement = simulerPlan;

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

function collecterBloquantesTransitives(cibleId, tachesEntree = [], attentesPlan = {}) {
  const parId = new Map((tachesEntree || []).map((t) => [String(t.id), t]));
  const parProjet = new Map();
  for (const t of tachesEntree || []) {
    if (t?.projetId) {
      const cle = String(t.projetId);
      if (!parProjet.has(cle)) parProjet.set(cle, []);
      parProjet.get(cle).push(String(t.id));
    }
  }

  const vues = new Set();
  const pile = [String(cibleId)];
  while (pile.length) {
    const cur = pile.pop();
    const t = parId.get(cur);
    for (const b of t?.bloqueePar || []) {
      if (b.type === "projet") {
        for (const tid of parProjet.get(String(b.id)) || []) {
          if (tid !== String(cibleId) && !vues.has(tid)) {
            vues.add(tid);
            pile.push(tid);
          }
        }
      } else {
        const bid = String(b.id);
        if (bid !== String(cibleId) && !vues.has(bid)) {
          vues.add(bid);
          pile.push(bid);
        }
      }
    }
    for (const bid of attentesPlan?.[cur] || []) {
      const s = String(bid);
      if (s !== String(cibleId) && !vues.has(s)) {
        vues.add(s);
        pile.push(s);
      }
    }
  }
  return [...vues];
}

export async function passerPlusTot(idBrut, { finAvant = null, maintenant = Date.now(), tz = TZ } = {}) {
  const id = String(idBrut || "").trim();
  const ctx = await construireEntreePlan({ maintenant, tz });
  const tacheCible = ctx.entree.taches.find((t) => String(t.id) === id);
  if (!tacheCible) throw Object.assign(new Error(`Tâche introuvable : ${id}`), { statut: 404 });

  const cacheValide =
    ctx.dernier?.empreinte === ctx.empreinte &&
    Array.isArray(ctx.dernier?.plan?.placements) &&
    ctx.dernier?.plan?.attentes &&
    ctx.dernier?.plan?.horizon;

  const planBase = cacheValide
    ? ctx.dernier.plan
    : await appelerWorker("planifier", { entree: ctx.entree, rechercheMax: 80 });

  const pActuel = (planBase.placements || []).find((p) => String(p.id) === id) || null;
  const actuelDebut = pActuel?.debut ?? null;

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
    rechercheMax: 80,
    planBase,
  });

  const titresMap = new Map(ctx.entree.taches.map((t) => [String(t.id), t.titre]));
  const pistes = (rep.gestes || [])
    .filter((g) => g.passe || (actuelDebut && g.debut && g.debut < actuelDebut))
    .slice(0, 5)
    .map((g) => traduireGesteEnPiste(g, tacheCible, actuelDebut, titresMap));

  // Repli d'épinglage manuel : ne JAMAIS proposer d'épingler avant la fin d'une tâche bloquante !
  if (!pistes.length && tacheCible.duree && !tacheCible.enAttente) {
    const placementsParId = new Map((planBase.placements || []).map((p) => [String(p.id), p]));
    const bloquantesIds = collecterBloquantesTransitives(id, ctx.entree.taches, planBase.attentes);
    const bloquanteNonPlacee = bloquantesIds.some((bid) => !placementsParId.has(bid));

    if (!bloquanteNonPlacee) {
      const finMaxBloquantes = bloquantesIds.length
        ? Math.max(...bloquantesIds.map((bid) => placementsParId.get(bid).fin))
        : 0;
      const borneMin = Math.max(maintenant + 5 * MIN, finMaxBloquantes, Number.isFinite(tacheCible.libreA) ? tacheCible.libreA : 0);
      const prochain = Math.ceil(borneMin / (15 * MIN)) * (15 * MIN);

      if (!actuelDebut || prochain < actuelDebut) {
        pistes.push({
          code: "epingler-maintenant",
          libelle:
            finMaxBloquantes > maintenant + 5 * MIN
              ? "Épingler dès la fin de sa tâche bloquante"
              : "Épingler directement au prochain créneau aujourd'hui",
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

export function prochainLundiISO(maintenant = Date.now(), tz = TZ) {
  const aujourdhuiISO = jourLocalDe(maintenant, tz);
  const dow = new Date(`${aujourdhuiISO}T12:00:00Z`).getUTCDay(); // 0=dim, 1=lun, ..., 6=sam
  const deltaJours = dow === 1 ? 7 : (8 - dow) % 7;
  return ajouterJoursISO(aujourdhuiISO, deltaJours);
}

export function formaterDureeHumaine(minutesBrutes) {
  const m = Math.max(0, Math.round(Number(minutesBrutes) || 0));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) {
    const h = Math.floor(m / 60);
    const reste = m % 60;
    return reste ? `${h} h ${String(reste).padStart(2, "0")}` : `${h} h`;
  }
  const j = Math.round((m / (24 * 60)) * 10) / 10;
  return `${String(j).replace(".", ",")} j`;
}

function estTacheFerme(t) {
  const ech = String(t?.echeanceType || "").toLowerCase();
  return ech === "ferme" || ech === "hard";
}

export async function soulagerSemaine({ maintenant = Date.now(), tz = TZ, forcer = false } = {}) {
  const ctx = await construireEntreePlan({ maintenant, tz });
  const cleCache = `${ctx.empreinte}:${jourLocalDe(maintenant, tz)}`;

  if (!forcer) {
    const garde = cacheSoulager.get(cleCache);
    if (garde && maintenant - garde.ts < FRAICHEUR_PLAN_MS) {
      return structuredClone(garde.valeur);
    }
  }

  const planBaseCache =
    ctx.dernier?.empreinte === ctx.empreinte && Array.isArray(ctx.dernier?.plan?.placements)
      ? ctx.dernier.plan
      : null;

  // Uniquement des candidates strictement non-`ferme` et non-`epingle` !
  const candidatesSouples = ctx.entree.taches
    .filter((t) => !estTacheFerme(t) && !t.epingle && !t.rappel && typeof t.duree === "number" && t.duree > 0 && !t.enAttente)
    .map((t) => String(t.id));

  const { base, soulager: rep, heuresSup } = await appelerWorker("soulager", {
    entree: ctx.entree,
    candidates: candidatesSouples,
    max: 16,
    rechercheMax: 50,
    planBase: planBaseCache,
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

  const lundiProchain = prochainLundiISO(maintenant, tz);
  const lundiProchain18h = new Date(`${lundiProchain}T17:00:00Z`).toISOString();
  const scenarios = [];

  // Scénario A : Heures sup ciblées SI elles sauvent réellement au moins une échéance (`meilleureHs.sauve > 0`) ;
  // sinon (Δ=0), remplacer par un vrai scénario utile (découper les gros blocs souples + décaler les basses priorités) !
  if (surcharge) {
    const meilleureHs = (heuresSup || []).find((h) => (h?.sauve || 0) > 0) || null;
    const fermesEnDanger = ctx.entree.taches.filter(
      (t) =>
        estTacheFerme(t) &&
        ((rep.enRetard || []).includes(String(t.id)) || nonPlaceesDues.some((n) => String(n.id) === String(t.id))),
    );

    if (meilleureHs) {
      const ciblesHs = (fermesEnDanger.length ? fermesEnDanger : ctx.entree.taches.filter(estTacheFerme)).slice(0, 3);
      if (ciblesHs.length) {
        scenarios.push({
          id: "scenario-a-heures-sup",
          etiquette: "A",
          titre: `Ouvrir ${meilleureHs.minutes} min le ${meilleureHs.jour} (${meilleureHs.plage.des}–${meilleureHs.plage.jusqua})`,
          description: `Élargit uniquement le ${meilleureHs.moment} du ${meilleureHs.jour} pour absorber le dépassement sans repousser tes livrables.`,
          effets: [
            `Sauve ${meilleureHs.sauve} échéance${meilleureHs.sauve > 1 ? "s" : ""} ferme${meilleureHs.sauve > 1 ? "s" : ""}`,
            `+${formaterDureeHumaine(meilleureHs.minutes)} hors horaires habituels`,
          ],
          actions: ciblesHs.map((c) => ({
            type: "place",
            id: String(c.id),
            nom: c.titre,
            heuresSup: true,
          })),
        });
      }
    }

    if (!scenarios.length) {
      // Les heures sup seules donnent Δ=0 : proposer un vrai levier structurel immédiat
      const grossesSouples = ctx.entree.taches
        .filter(
          (t) =>
            !estTacheFerme(t) &&
            !t.epingle &&
            !t.rappel &&
            (t.duree || 0) >= 60 &&
            (!t.morceauMin || t.morceauMin > 30),
        )
        .sort((a, b) => (b.duree || 0) - (a.duree || 0))
        .slice(0, 2);

      const bassesPriorites = ctx.entree.taches
        .filter(
          (t) =>
            !estTacheFerme(t) &&
            !t.epingle &&
            !t.rappel &&
            (t.duree || 0) > 0 &&
            (t.priorite === "LOW" || t.priorite === "MEDIUM") &&
            !grossesSouples.some((g) => String(g.id) === String(t.id)),
        )
        .sort((a, b) => (a.priorite === "LOW" ? -1 : 1) - (b.priorite === "LOW" ? -1 : 1) || (b.duree || 0) - (a.duree || 0))
        .slice(0, 2);

      const actionsUtiles = [
        ...grossesSouples.map((g) => ({
          type: "modifier",
          id: String(g.id),
          nom: g.titre,
          morceau_min: 30,
        })),
        ...bassesPriorites.map((b) => ({
          type: "modifier",
          id: String(b.id),
          nom: b.titre,
          pas_avant: lundiProchain,
          echeance: lundiProchain18h,
          echeance_type: "souple",
        })),
      ];

      if (actionsUtiles.length) {
        const minLiberees = bassesPriorites.reduce((s, b) => s + (b.duree || 30), 0);
        scenarios.push({
          id: grossesSouples.length ? "scenario-a-decouper-et-alleger" : "scenario-a-decaler-basses-priorites",
          etiquette: "A",
          titre:
            grossesSouples.length && bassesPriorites.length
              ? `Découper ${grossesSouples.length} gros bloc(s) et reporter ${bassesPriorites.length} priorité(s) basse/moyenne`
              : grossesSouples.length
                ? `Découper ${grossesSouples.length} grosse(s) tâche(s) souple(s) en créneaux de 30 min`
                : `Décaler ${bassesPriorites.length} tâche(s) de priorité basse/moyenne à lundi prochain`,
          description:
            "Les heures sup seules ne suffisent pas sur ces échéances : assouplir les gros blocs et repousser le secondaire dégage immédiatement tes créneaux critiques.",
          effets: [
            ...grossesSouples.map((g) => `Découpe « ${g.titre} » (${formaterDureeHumaine(g.duree)}) en créneaux de 30 min`),
            ...(minLiberees > 0 ? [`Libère ${formaterDureeHumaine(minLiberees)} vers lundi (${lundiProchain})`] : []),
          ],
          actions: actionsUtiles,
        });
      }
    }
  }

  // Scénario B : Reporter les tâches souples qui bloquent le passage (JAMAIS de tâche `ferme` ni `epingle` !)
  const soulagementsSouples = (rep.soulagements || []).filter((s) => {
    const t = parId.get(String(s.id));
    return t && !estTacheFerme(t) && !t.epingle;
  });

  if (soulagementsSouples.length) {
    const top = soulagementsSouples.slice(0, 3);
    const sauveesIds = [...new Set(top.flatMap((s) => s.sauvees || []))];
    const sauveesTitres = sauveesIds.map((id) => parId.get(String(id))?.titre || id);
    const dureeLiberee = top.reduce((s, x) => s + (x.duree || 30), 0);
    const retardReduitMin = Math.max(0, Math.round(top.reduce((s, x) => s + (x.retardEnMoinsMin || 0), 0)));
    const nbSauvees = sauveesTitres.length || top.length;

    const effetRetard =
      retardReduitMin > 0
        ? retardReduitMin <= 12 * 60
          ? `Réduit le retard cumulé de ${formaterDureeHumaine(retardReduitMin)}`
          : `Résorbe ${formaterDureeHumaine(retardReduitMin)} de retard sur ${nbSauvees} tâche${nbSauvees > 1 ? "s" : ""}`
        : `Libère ${formaterDureeHumaine(dureeLiberee)} sur la semaine`;

    scenarios.push({
      id: "scenario-b-reporter-souples",
      etiquette: scenarios.length === 0 ? "A" : "B",
      titre:
        top.length === 1
          ? `Reporter « ${top[0].titre} » à lundi prochain`
          : `Reporter ${top.length} tâches souples à lundi prochain`,
      description: `Libère ${formaterDureeHumaine(dureeLiberee)} tout de suite pour faire passer tes engagements critiques dans tes horaires normaux.`,
      effets: [
        ...(sauveesTitres.length ? [`Sauve : ${sauveesTitres.slice(0, 3).join(", ")}`] : []),
        effetRetard,
      ],
      actions: top.map((s) => ({
        type: "modifier",
        id: String(s.id),
        nom: s.titre,
        pas_avant: lundiProchain,
        echeance: lundiProchain18h,
        echeance_type: "souple",
      })),
    });
  } else if (surcharge) {
    // Repli strictement non-ferme et non-épinglé
    const dejaDansA = new Set((scenarios[0]?.actions || []).map((a) => String(a.id)));
    const flexibles = ctx.entree.taches
      .filter(
        (t) =>
          !estTacheFerme(t) &&
          !t.epingle &&
          !t.rappel &&
          (t.duree || 0) > 0 &&
          t.priorite !== "ASAP" &&
          !dejaDansA.has(String(t.id)),
      )
      .sort((a, b) => (b.duree || 0) - (a.duree || 0))
      .slice(0, 3);
    if (flexibles.length) {
      const dureeFlex = flexibles.reduce((s, x) => s + (x.duree || 30), 0);
      scenarios.push({
        id: "scenario-b-decaler-secondaires",
        etiquette: scenarios.length === 0 ? "A" : "B",
        titre: `Décaler ${flexibles.length} tâche(s) souple(s) à lundi prochain`,
        description: `Dégage ${formaterDureeHumaine(dureeFlex)} pour absorber la surcharge sans toucher aux échéances fermes ni aux urgences ASAP.`,
        effets: flexibles.map((f) => `Décale « ${f.titre} » (${formaterDureeHumaine(f.duree || 30)}) → ${lundiProchain}`),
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

  // Scénario C : Purger / reprogrammer les vieilles tâches (> 6 j) ou alléger l'arrière-plan souple
  if (vieillesTaches.length > 0 || surcharge) {
    const vieillesNonEpinglees = vieillesTaches.filter((v) => {
      const t = parId.get(String(v.id));
      return t && !estTacheFerme(t) && !t.epingle;
    });
    const ciblesC = vieillesNonEpinglees.length
      ? vieillesNonEpinglees.slice(0, 4)
      : ctx.entree.taches
          .filter((t) => !estTacheFerme(t) && !t.epingle && !t.rappel && (t.priorite === "LOW" || t.priorite === "MEDIUM"))
          .slice(-3)
          .map((t) => ({ id: String(t.id), titre: t.titre, dureeMin: t.duree || 30 }));

    if (ciblesC.length) {
      const etiq = scenarios.length === 0 ? "A" : scenarios.length === 1 ? "B" : "C";
      scenarios.push({
        id: "scenario-c-alleger-arriere",
        etiquette: etiq,
        titre: vieillesNonEpinglees.length
          ? `Sortir ${ciblesC.length} vieille(s) tâche(s) en retard (> 6 j) vers lundi prochain`
          : `Alléger la fin de semaine (${ciblesC.length} tâche(s) souples)`,
        description: vieillesNonEpinglees.length
          ? "Ces tâches traînent depuis plus d'une semaine et brouillent la visibilité : les reprogrammer proprement nettoie ta journée."
          : "Protège ta marge de récupération en reportant les tâches souples non urgentes.",
        effets: ciblesC.map((v) => `Reprogramme « ${v.titre} » → ${lundiProchain}`),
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

  const resultat = {
    surcharge,
    manqueMin: Math.round(manqueMin),
    enRetardCount: casseesCount,
    scenarios: scenarios.slice(0, 3),
    vieillesTaches,
  };

  if (cacheSoulager.size >= 24) {
    const premiereCle = cacheSoulager.keys().next().value;
    if (premiereCle) cacheSoulager.delete(premiereCle);
  }
  cacheSoulager.set(cleCache, { ts: maintenant, valeur: structuredClone(resultat) });

  return resultat;
}
