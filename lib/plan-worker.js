// Worker dédié aux calculs de planification de cadence-moteur (plan-studio-v1).
//
// Exécuté hors de la boucle d'événements principale (node:worker_threads) :
// même une recherche d'ordre sur 200+ tâches, une simulation Avant/Après ou
// une passe de `soulager` ne gèle jamais les réponses HTTP du serveur.

import { parentPort } from "node:worker_threads";
import {
  planifier,
  pourquoi,
  simuler,
  quePourPasser,
  soulager,
  proposerHeuresSup,
} from "cadence-moteur";

const REGLAGES_DEFAUT = Object.freeze({
  regles: { place: true },
  rechercheMax: 600,
});

function entreePreparee(entree = {}) {
  const parametres = {
    ...REGLAGES_DEFAUT,
    ...(entree.parametres || {}),
    regles: {
      ...REGLAGES_DEFAUT.regles,
      ...(entree.parametres?.regles || {}),
    },
  };
  return {
    ...entree,
    profil: entree.profil || "perso",
    parametres,
  };
}

function enrichirPourApp(plan) {
  if (!plan || typeof plan !== "object") return plan;
  const explications = {};
  for (const p of plan.placements || []) {
    const pq = pourquoi(plan, p.id);
    if (pq) {
      explications[p.id] = {
        lignes: pq.lignes || [],
        regle: pq.regle || p.regle || null,
      };
    }
  }
  for (const n of plan.nonPlaces || []) {
    const pq = pourquoi(plan, n.id);
    if (pq) {
      explications[n.id] = {
        lignes: pq.lignes || [],
        regle: pq.regle || n.genre || null,
      };
    }
  }
  return { ...plan, explications };
}

function executerOp(op, payload = {}) {
  switch (op) {
    case "planifier": {
      const e = entreePreparee(payload.entree);
      const plan = planifier(e);
      return enrichirPourApp(plan);
    }
    case "simuler": {
      const e = entreePreparee(payload.entree);
      const options = {};
      if (payload.planActuel) options.planActuel = payload.planActuel;
      return simuler(e, payload.changement || {}, options);
    }
    case "quePourPasser": {
      const e = entreePreparee(payload.entree);
      const options = { max: payload.max ?? 8 };
      if (payload.finAvant !== undefined) options.finAvant = payload.finAvant;
      if (payload.planBase) options.planBase = payload.planBase;
      return quePourPasser(e, payload.id, options);
    }
    case "soulager": {
      const e = entreePreparee(payload.entree);
      const options = { max: payload.max ?? 40 };
      if (payload.candidates) options.candidates = payload.candidates;
      const base = payload.planBase || planifier(e);
      options.planBase = base;
      const repSoulager = soulager(e, options);
      let heuresSup = [];
      if (repSoulager.enRetard.length > 0 || (base.risques || []).some((r) => r.code === "promesse-cassee")) {
        try {
          heuresSup = proposerHeuresSup(e, { pasMin: 30, maxMin: 120, coeur: planifier });
        } catch {
          heuresSup = [];
        }
      }
      return { base, soulager: repSoulager, heuresSup };
    }
    default:
      throw new Error(`Opération plan-worker inconnue : ${String(op)}`);
  }
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    const { id, op, payload } = msg || {};
    try {
      const resultat = executerOp(op, payload);
      parentPort.postMessage({ id, ok: true, resultat });
    } catch (err) {
      parentPort.postMessage({
        id,
        ok: false,
        erreur: { message: err?.message || String(err), name: err?.name || "Error" },
      });
    }
  });
}

export { executerOp, entreePreparee, enrichirPourApp };
