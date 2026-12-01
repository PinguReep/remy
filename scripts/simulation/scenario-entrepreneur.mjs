// Scénario 1 — L'entrepreneur multi-casquettes (Sam, 4 domaines de vie, 150+ tâches).
//
// Teste empiriquement :
//   1. 4 domaines de vie simultanés (SaaS Atelier, EP Studio sanctuarisé,
//      Coupé Vintage en attente de pièce avec `libreA` + blocages, Proches & Bonheur).
//   2. Montée en charge à 150+ tâches (défaut 160) : temps de réponse dashboard / semaine / plan.
//   3. Aléa n°1 : retard de 45 min sur une tâche critique client → simulation Avant/Après
//      (`/api/plan/simuler` si dispo), décalage et mesure de la stabilité du plan.
//   4. Aléa n°2 : rendez-vous imprévu (appel d'urgence client de 60 min) → protection
//      de la session studio sanctuarisée et des soirées proches.
//   5. Aléa n°3 : routine manquée (compta récurrente du lundi non faite) → visibilité
//      dans le bilan/briefing sans crash ni culpabilisation.
//   6. Vérification qu'aucune tâche bloquée (montage/carrosserie Coupé Vintage) n'est
//      proposée comme action « à faire maintenant ».

import { genererTachesEntrepreneur, genererEvenementsSemaine } from "./donnees-sam.mjs";
import { calculerStabilitePlan, calculerEcheancesFermes } from "./mesurer.mjs";

const MIN = 60_000;
const H = 60 * MIN;

function extrairePlacements(dashboard, plan) {
  if (Array.isArray(plan?.placements) && plan.placements.length) {
    return plan.placements.map((p) => ({
      id: p.tacheId || p.id,
      debut: p.debut,
      fin: p.fin,
      epingle: Boolean(p.epingle),
    }));
  }
  const items = dashboard?.journee?.items || [];
  return items
    .filter((i) => i.type === "tache" && typeof i.debut === "number")
    .map((i) => ({ id: i.id, debut: i.debut, fin: i.fin, epingle: Boolean(i.epingle) }));
}

export async function executerScenarioEntrepreneur(labo, { nombreTaches = 160, graine = 42 } = {}) {
  const { api, horloge, fauxMotion, fauxAgenda, collecteur } = labo;
  const debutMs = horloge.maintenant();

  await labo.initialiserSam();

  // 1. Semer 160 tâches fictives (4 domaines de vie) + événements fixes
  const taches = genererTachesEntrepreneur(debutMs, { nombre: Math.max(150, nombreTaches), graine });
  const evenements = genererEvenementsSemaine(debutMs);

  const modeNatif = labo.aCapacite("taches-remy-v1");
  if (fauxMotion) {
    for (const t of taches) fauxMotion.ajouter(t);
  }
  if (fauxAgenda) {
    for (const ev of evenements) fauxAgenda.ajouter(ev);
  }

  // Enregistrer les blocages de la chaîne Coupé Vintage via l'API (attendre pièce -> montage -> carrosserie)
  const resBlocage = await api("POST", "/api/motion/apply", {
    idCommande: "sim-ent-blocages",
    origine: "simulation",
    resume: "Chaîne d'attente pièce Coupé Vintage",
    actions: [
      { type: "attendre", cible: "sim-coupe-montage", cible_nom: "Monter l'embrayage neuf sur le Coupé Vintage", attend_ids: ["sim-coupe-commande"], noms_ids: { "sim-coupe-commande": "Attente livraison pièce embrayage Coupé Vintage" } },
      { type: "attendre", cible: "sim-coupe-carrosserie", cible_nom: "Déposer le Coupé Vintage chez le carrossier", attend_ids: ["sim-coupe-montage"], noms_ids: { "sim-coupe-montage": "Monter l'embrayage neuf sur le Coupé Vintage" } },
    ],
  });
  // Si la route motion/apply attend une création ou si le blocage passe par taches/:id/etat : on garde trace sans échouer.
  if (!resBlocage.ok) {
    await api("PUT", "/api/taches/sim-coupe-montage/etat", { etat: "attente", raison: "Attend livraison pièce embrayage" });
    await api("PUT", "/api/taches/sim-coupe-carrosserie/etat", { etat: "attente", raison: "Attend montage embrayage" });
  }

  // 2. Lecture initiale sous charge (150+ tâches)
  const dashAvant = await api("GET", "/api/dashboard?frais=1");
  const semAvant = await api("GET", "/api/semaine?jours=7");
  const rituelMatin = await api("GET", "/api/rituel");
  let planAvant = null;
  if (labo.aCapacite("plan-studio-v1")) {
    const p = await api("GET", "/api/plan");
    if (p.ok) planAvant = p.body;
  }

  const placementsAvant = extrairePlacements(dashAvant.body, planAvant);
  const echeancesAvant = calculerEcheancesFermes(taches, placementsAvant);

  // Vérifier que les tâches bloquées Coupé Vintage ne sont PAS proposées « à faire maintenant »
  const conseil = await api("GET", "/api/conseil?type=maintenant");
  const tacheConseillee = conseil.body?.conseil?.tache || "";
  const bloqueeProposee = /embrayage|carrossier/i.test(tacheConseillee);
  if (bloqueeProposee) {
    collecteur.noterFriction("tache_bloquee_proposee", `Le conseil propose une tâche bloquée : « ${tacheConseillee} »`, { severite: "haute" });
  }

  // 3. Aléa n°1 : retard de 45 min sur l'urgence client + test simulation Avant/Après
  horloge.avancer(45 * MIN);
  let simulationAvantApres = null;
  if (labo.aCapacite("plan-studio-v1")) {
    const sim = await api("POST", "/api/plan/simuler", { action: "prolonger", tacheId: "sim-urgence-client", minutes: 45 });
    if (sim.ok) simulationAvantApres = sim.body;
    await api("GET", "/api/taches/sim-urgence-client/passer-plus-tot");
    await api("PUT", "/api/taches/sim-studio-sanctuarise/place", { epingle: true });
  }

  // Appliquer le retard de 45 min (via API Motion/Rémy)
  const modifRetard = await api("POST", "/api/motion/apply", {
    idCommande: "sim-ent-retard-45",
    origine: "simulation",
    resume: "Retard de 45 min sur bug facturation client",
    actions: [{ type: "modifier", id: "sim-urgence-client", nom: "Corriger bug facturation client prioritaire (SaaS Atelier)", duree: "105" }],
  });
  if (fauxMotion) {
    const tUrg = fauxMotion.taches.get("sim-urgence-client");
    if (tUrg) {
      tUrg.scheduledStart = new Date(debutMs + 120 * MIN).toISOString();
      tUrg.scheduledEnd = new Date(debutMs + 225 * MIN).toISOString();
    }
  }

  // 4. Aléa n°2 : RDV imprévu (appel d'urgence client de 60 min en début d'après-midi)
  fauxAgenda?.ajouter({
    id: "ev-imprevu-client",
    summary: "Appel d'urgence panne client (imprévu)",
    start: new Date(debutMs + 5 * H).toISOString(),
    end: new Date(debutMs + 6 * H).toISOString(),
    attendees: [{ email: "urgence@exemple.test" }],
  });

  // 5. Aléa n°3 : routine manquée (compta du lundi non faite à 18h30)
  horloge.fixerJourEtHeure(debutMs, 0, 18, 30);
  const dashApres = await api("GET", "/api/dashboard?frais=1");
  const rituelSoir = await api("GET", "/api/rituel");
  let planApres = null;
  if (labo.aCapacite("plan-studio-v1")) {
    const p = await api("POST", "/api/plan/recalculer", { declencheur: "simulation-aleas" });
    if (p.ok) planApres = p.body;
  }

  const placementsApres = extrairePlacements(dashApres.body, planApres);
  const stabilite = calculerStabilitePlan(placementsAvant, placementsApres);
  const echeancesApres = calculerEcheancesFermes(taches, placementsApres);

  // Vérifier que la routine manquée apparaît bien dans ce qui a glissé / reste du soir
  const soir = rituelSoir.body?.soir || {};
  const routineDetectee =
    (soir.glisse || []).some((x) => /compta/i.test(x.titre)) ||
    (soir.reste || []).some((x) => /compta/i.test(x.titre));

  // Vérifier que la session studio sanctuarisée n'a pas été cassée
  const studioCasse = stabilite.epinglesCassees > 0;
  if (studioCasse) {
    collecteur.noterFriction("epingle_cassee", "Une session sanctuarisée (épinglée) a été déplacée lors du recalcul", { severite: "haute" });
  }

  // 6. Annulation (undo) du retard pour tester la réversibilité
  let undoOk = false;
  if (modifRetard.ok && modifRetard.body?.ledgerId) {
    const u = await api("POST", "/api/motion/undo", { id: modifRetard.body.ledgerId });
    undoOk = u.ok;
  }

  collecteur.enregistrerIndicateur("modeServeur", modeNatif ? "natif-cadence" : "compatibilite-motion");
  collecteur.enregistrerIndicateur("nombreTachesChargees", taches.length);
  collecteur.enregistrerIndicateur("dashboardLatenceMs", dashAvant.ms);
  collecteur.enregistrerIndicateur("semaineLatenceMs", semAvant.ms);
  collecteur.enregistrerIndicateur("stabilitePlan", stabilite);
  collecteur.enregistrerIndicateur("echeancesFermesAvant", echeancesAvant);
  collecteur.enregistrerIndicateur("echeancesFermesApres", echeancesApres);
  collecteur.enregistrerIndicateur("bloqueeProposeeATort", bloqueeProposee);
  collecteur.enregistrerIndicateur("routineManqueeDetectee", routineDetectee);
  collecteur.enregistrerIndicateur("simulationAvantApresActive", Boolean(simulationAvantApres));
  collecteur.enregistrerIndicateur("undoRetardOk", undoOk);

  const resume = collecteur.resumer();
  const ok =
    resume.api.erreurs5xx === 0 &&
    dashAvant.ok &&
    dashApres.ok &&
    semAvant.ok &&
    rituelMatin.ok &&
    rituelSoir.ok &&
    !bloqueeProposee &&
    !studioCasse;

  return { ok, resume, stabilite, echeancesApres, routineDetectee, undoOk };
}
