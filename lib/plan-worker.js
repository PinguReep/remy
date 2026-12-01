// Worker dédié aux calculs de planification de cadence-moteur (plan-studio-v1).
//
// Deux instances distinctes tournent en parallèle (orchestrées par `lib/plan.js`) :
//   1. Voie interactive (`planifier`, `simuler`) : jamais bloquée par un calcul analytique ;
//   2. Voie analytique (`quePourPasser`, `soulager`) : exploration bornée et ultra-rapide
//      même sur des backlogs de 200+ tâches avec horaires nommés.

import { parentPort } from "node:worker_threads";
import {
  planifier,
  planifierSansRecherche,
  direVrai,
  pourquoi,
  simuler,
  quePourPasser,
  soulager,
  proposerHeuresSup,
} from "cadence-moteur";

const REGLAGES_DEFAUT = Object.freeze({
  regles: { place: true },
  rechercheMax: 250,
});

function entreePreparee(entree = {}, rechercheMaxOverride = undefined) {
  const nbTaches = Array.isArray(entree?.taches) ? entree.taches.length : 0;
  const rMaxExplicite = Number.isFinite(rechercheMaxOverride)
    ? rechercheMaxOverride
    : entree?.parametres?.rechercheMax;
  const rechercheMax = Number.isFinite(rMaxExplicite)
    ? rMaxExplicite
    : nbTaches > 100
      ? 25
      : REGLAGES_DEFAUT.rechercheMax;

  const parametres = {
    ...REGLAGES_DEFAUT,
    ...(entree.parametres || {}),
    rechercheMax,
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

function coeurRapideSiGrosBacklog(nbTaches, rMax = 80) {
  // Dès que `horairesNommes` est actif sur 100+ tâches, `decider.js` passe en `horsModele`
  // où chaque ordre testé rejoue tout le moteur : on borne strictement les ordres ou on
  // utilise le moteur fidèle enrichi `direVrai(planifierSansRecherche(x), x)`.
  if (nbTaches > 100) {
    return (x) => direVrai(planifierSansRecherche(x), x);
  }
  return (x) =>
    planifier({
      ...x,
      parametres: {
        ...(x.parametres || {}),
        rechercheMax: Math.min(Number(x.parametres?.rechercheMax) || rMax, rMax),
      },
    });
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

function estFermeOuEpinglee(t) {
  if (!t || typeof t !== "object") return true;
  const ech = String(t.echeanceType || "").toLowerCase();
  if (ech === "ferme" || ech === "hard") return true;
  if (t.epingle) return true;
  return false;
}

function executerOp(op, payload = {}) {
  switch (op) {
    case "planifier": {
      const e = entreePreparee(payload.entree, payload.rechercheMax);
      const plan = planifier(e);
      return enrichirPourApp(plan);
    }
    case "simuler": {
      const nbTaches = Array.isArray(payload.entree?.taches) ? payload.entree.taches.length : 0;
      const rMaxDemande = payload.rechercheMax ?? 100;
      const rMaxEffectif = nbTaches > 100 ? Math.min(rMaxDemande, 8) : rMaxDemande;
      const e = entreePreparee(payload.entree, rMaxEffectif);
      const options = {};
      if (payload.planActuel) options.planActuel = payload.planActuel;
      if (nbTaches > 140) {
        options.coeur = (x) => direVrai(planifierSansRecherche(x), x);
      }
      return simuler(e, payload.changement || {}, options);
    }
    case "quePourPasser": {
      const nbTaches = Array.isArray(payload.entree?.taches) ? payload.entree.taches.length : 0;
      const rMax = payload.rechercheMax ?? 80;
      const e = entreePreparee(payload.entree, nbTaches > 100 ? Math.min(rMax, 12) : rMax);
      const options = {
        max: payload.max ?? 8,
        coeur: coeurPourPasser(nbTaches, rMax),
      };
      if (payload.finAvant !== undefined) options.finAvant = payload.finAvant;
      if (payload.planBase) options.planBase = payload.planBase;
      return quePourPasser(e, payload.id, options);
    }
    case "soulager": {
      const nbTaches = Array.isArray(payload.entree?.taches) ? payload.entree.taches.length : 0;
      const rMax = payload.rechercheMax ?? 50;
      const e = entreePreparee(payload.entree, nbTaches > 80 ? Math.min(rMax, 10) : rMax);
      const coeurRapide = coeurRapideSiGrosBacklog(nbTaches, rMax);
      const base = payload.planBase || coeurRapide(e);

      // Restreindre strictement aux meilleures candidates NON-fermes et NON-épinglées
      const plafondCands = nbTaches > 120 ? 10 : 16;
      const maxCands = Math.min(payload.max ?? plafondCands, plafondCands);
      const tachesEligibles = (e.taches || []).filter(
        (t) => !estFermeOuEpinglee(t) && !t.rappel && typeof t.duree === "number" && t.duree > 0 && !t.enAttente,
      );
      const idsAutorises = payload.candidates
        ? new Set(payload.candidates.map(String))
        : new Set(tachesEligibles.map((t) => String(t.id)));

      const parPlacement = new Map((base.placements || []).map((p) => [String(p.id), p]));
      const ciblesCassees = [
        ...(base.placements || []).filter((p) => p.etat === "casse" || p.tenue === false).map((p) => p.fin),
        ...(base.nonPlaces || [])
          .filter((n) => n.etat === "casse" && Number.isFinite(n.echeance))
          .map((n) => n.echeance),
      ];
      const horizonConflit = ciblesCassees.length ? Math.max(...ciblesCassees) : Infinity;

      const candidates = tachesEligibles
        .filter((t) => idsAutorises.has(String(t.id)))
        .filter((t) => {
          const p = parPlacement.get(String(t.id));
          return !p || p.debut <= horizonConflit || p.etat === "casse";
        })
        .sort((a, b) => {
          const asapA = a.priorite === "ASAP" ? 1 : 0;
          const asapB = b.priorite === "ASAP" ? 1 : 0;
          if (asapA !== asapB) return asapA - asapB;
          return (b.duree || 0) - (a.duree || 0);
        })
        .slice(0, maxCands)
        .map((t) => String(t.id));

      const repSoulager = soulager(e, {
        candidates,
        max: maxCands,
        planBase: base,
        coeur: coeurRapide,
      });

      let heuresSup = [];
      if (repSoulager.enRetard.length > 0 || (base.risques || []).some((r) => r.code === "promesse-cassee")) {
        try {
          let essaisHs = 0;
          const maxEssaisHs = nbTaches > 120 ? 2 : nbTaches > 80 ? 4 : 8;
          const coeurHs = (x) => {
            if (++essaisHs > maxEssaisHs) return base;
            return coeurRapide(x);
          };
          heuresSup = proposerHeuresSup(e, {
            pasMin: nbTaches > 80 ? 60 : 30,
            maxMin: 120,
            coeur: coeurHs,
          });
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

function coeurPourPasser(nbTaches, rMax) {
  return coeurRapideSiGrosBacklog(nbTaches, rMax);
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
