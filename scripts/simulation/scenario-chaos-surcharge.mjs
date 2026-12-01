// Scénario 2 — Chaos, captures brutes, surcharge 130 % & coupure réseau.
//
// Teste empiriquement :
//   1. 30 captures vocales brutes :
//      - 6 listes de courses multi-articles (« tomates, lait, œufs »…) -> routées en Listes (0 tâche)
//      - 15 idées de business à 1h du matin -> routées dans l'Incubateur / Idées (0 pollution agenda)
//      - 5 rappels flous -> routés en Rappels (aucune heure inventée)
//      - 4 tâches sans durée -> routées en Tâches sans crash
//   2. Chaîne de blocages inter-projets (Projet Déploiement Client B attend Finir module facturation).
//   3. Échéance ferme intenable à 130 % de charge -> appel de `/api/plan/soulager`
//      (et vérification des menaces `/api/rituel` en mode compatibilité).
//   4. Coupure réseau simulée (503 + coupure TCP sur le service externe) -> aucune
//      erreur 500 non gérée, dégradation propre, puis rétablissement vérifié.

import { genererCapturesChaos } from "./donnees-sam.mjs";
import { evaluerRoutageCapture, normaliserClasseCapture } from "./mesurer.mjs";

const H = 3_600_000;

export async function executerScenarioChaosSurcharge(labo) {
  const { api, horloge, fauxMotion, cerveauService, collecteur } = labo;
  const debutMs = horloge.maintenant();

  await labo.initialiserSam();

  const captures = genererCapturesChaos();
  const resultatsRoutage = [];
  let coursesEnregistrees = 0;
  let ideesEnIncubateur = 0;
  let rappelsEnregistres = 0;
  let tachesSansDureeCreees = 0;

  const aIncubateurV2 = labo.aCapacite("incubateur-v1");
  const aArticlesDirectV2 = labo.aCapacite("taches-remy-v1");

  // 1. Rejouer les 30 captures vocales brutes (en plaçant l'horloge à 01:12 pour les idées nocturnes)
  for (const cap of captures) {
    if (cap.heureNuit) horloge.fixerJourEtHeure(debutMs, 1, 1, 12);
    else horloge.fixerJourEtHeure(debutMs, 0, 11, 20);

    const analyse = await api("POST", "/api/capture/analyser", { texte: cap.texte });
    const premier = analyse.body?.elements?.[0] || null;
    const classe = normaliserClasseCapture(premier?.nature);
    resultatsRoutage.push({ id: cap.id, texte: cap.texte, attendu: cap.attendu, observe: classe });

    if (!analyse.ok || !premier) {
      collecteur.noterFriction("capture_echec", `Analyse échouée pour « ${cap.texte} » (${analyse.status})`, { severite: "haute" });
      continue;
    }

    // Appliquer le routage observé dans le bon espace Rémy
    if (classe === "liste") {
      const articles = premier.articles?.length ? premier.articles : [premier.titre];
      if (aArticlesDirectV2) {
        const r = await api("POST", "/api/listes/articles", { liste: "Courses", texte: cap.texte });
        if (r.ok) coursesEnregistrees += articles.length;
      } else {
        const r = await api("POST", "/api/listes/courses/elements", {
          elements: articles.map((a, idx) => ({ id: `${cap.id}-${idx}`, texte: a })),
        });
        if (r.ok) coursesEnregistrees += articles.length;
      }
    } else if (classe === "incubateur") {
      if (aIncubateurV2) {
        const r = await api("POST", "/api/incubateur", { titre: premier.titre, origine: "capture-nuit" });
        if (r.ok) ideesEnIncubateur++;
      } else {
        const r = await api("POST", "/api/dossiers/idees/notes", {
          notes: [{ id: cap.id, texte: premier.titre }],
        });
        if (r.ok) ideesEnIncubateur++;
      }
    } else if (classe === "rappel") {
      const r = await api("POST", "/api/rappels", {
        rappels: [{ id: cap.id, texte: premier.titre, ...(premier.quand ? { quand: premier.quand } : {}) }],
      });
      if (r.ok) rappelsEnregistres++;
    } else if (classe === "tache") {
      const r = await api("POST", "/api/motion/apply", {
        idCommande: `cmd-${cap.id}`,
        origine: "capture",
        resume: `Tâche capturée : ${premier.titre}`,
        actions: [{ type: "creer", nom: premier.titre, duree: premier.dureeMin ? String(premier.dureeMin) : "30", priorite: "MEDIUM" }],
      });
      if (r.ok) tachesSansDureeCreees++;
    }
  }

  const bilanRoutage = evaluerRoutageCapture(resultatsRoutage);
  if (bilanRoutage.pollutionAgenda > 0) {
    collecteur.noterFriction(
      "pollution_agenda",
      `${bilanRoutage.pollutionAgenda} course(s) ou idée(s) nocturne(s) ont pollué l'agenda en tant que tâche/RDV`,
      { severite: "haute" },
    );
  }

  // 2. Chaîne de blocages inter-projets + surcharge à 130 % de charge avec échéance ferme intenable
  horloge.fixerJourEtHeure(debutMs, 1, 9, 0);
  const demain = horloge.maintenant();

  await api("PUT", "/api/dossiers/projet-facturation", { nom: "Module Facturation V2" });
  await api("PUT", "/api/dossiers/projet-deploiement-b", { nom: "Déploiement Client B" });

  // Injecter ~13 h de tâches fermes dues AUJOURD'HUI alors qu'une journée utile offre ~9-10 h (≈ 130 % charge)
  const surchargeTaches = [
    { id: "sur-1", name: "Validation devis architecture Client B", duration: 90, priority: "ASAP", dueDate: new Date(demain + 8 * H).toISOString(), deadlineType: "HARD" },
    { id: "sur-2", name: "Finir module facturation multi-taux", duration: 120, priority: "ASAP", dueDate: new Date(demain + 8 * H).toISOString(), deadlineType: "HARD" },
    { id: "sur-3", name: "Déploiement Client B en préproduction", duration: 120, priority: "ASAP", dueDate: new Date(demain + 9 * H).toISOString(), deadlineType: "HARD" },
    { id: "sur-4", name: "Migration données comptables 2025", duration: 120, priority: "HIGH", dueDate: new Date(demain + 9 * H).toISOString(), deadlineType: "HARD" },
    { id: "sur-5", name: "Recette complète exports PDF et TVA", duration: 120, priority: "HIGH", dueDate: new Date(demain + 9 * H).toISOString(), deadlineType: "HARD" },
    { id: "sur-6", name: "Audit sécurité avant mise en ligne", duration: 120, priority: "HIGH", dueDate: new Date(demain + 9 * H).toISOString(), deadlineType: "HARD" },
    { id: "sur-7", name: "Support urgence 3 clients bloqués", duration: 90, priority: "ASAP", dueDate: new Date(demain + 8 * H).toISOString(), deadlineType: "HARD" },
  ];
  if (fauxMotion) {
    for (const t of surchargeTaches) fauxMotion.ajouter(t);
  }

  // Chaîne de blocage : sur-3 attend sur-2 qui attend sur-1
  await api("PUT", "/api/taches/sur-2/etat", { etat: "attente", raison: "Attend validation devis (sur-1)" });
  await api("PUT", "/api/taches/sur-3/etat", { etat: "attente", raison: "Attend module facturation (sur-2)" });

  // Rafraîchir la lecture Motion/planning après injection de la charge à 130 %
  await api("GET", "/api/dashboard?frais=1");

  let soulagement = null;
  if (labo.aCapacite("plan-studio-v1")) {
    const s = await api("GET", "/api/plan/soulager");
    if (s.ok) soulagement = s.body;
  }
  const rituelSurcharge = await api("GET", "/api/rituel");
  const menacees = rituelSurcharge.body?.menacees || [];
  const surchargeDetectee = Boolean(soulagement?.surcharge) || menacees.some((m) => m.raison === "capacite" || m.raison === "sans-creneau");
  if (!surchargeDetectee) {
    collecteur.noterFriction("surcharge_non_detectee", "Charge à 130 % avec échéances fermes non signalée en menace/soulagement", { severite: "haute" });
  }

  // 3. Coupure réseau simulée sur les services externes (faux Motion + faux Cerveau)
  if (fauxMotion) {
    fauxMotion.pannes.push({ chemin: /.*/, code: 0, fois: 2 }); // coupure TCP brutale
    fauxMotion.pannes.push({ chemin: /.*/, code: 503, fois: 1 });
  }
  if (cerveauService?.etat?.pannes) {
    cerveauService.etat.pannes.push({ code: 503, fois: 1 });
  }

  // Ignorer les métriques 5xx attendues pendant l'injection volontaire de pannes externes,
  // mais vérifier que le serveur survit proprement et renvoie du JSON lisible (jamais un crash)
  const dashPendantPanne = await api("GET", "/api/dashboard?frais=1", undefined, { ignorerMetrique: true });
  const analysePendantPanne = await api("POST", "/api/capture/analyser", { texte: "Vérifier reprise après panne" }, { ignorerMetrique: true });
  const serveurSurvitPanne = dashPendantPanne.status > 0 && dashPendantPanne.status !== 500 && analysePendantPanne.status > 0 && analysePendantPanne.status !== 500;
  if (!serveurSurvitPanne) {
    collecteur.noterFriction(
      "crash_coupure_reseau",
      `Réponse fragile pendant coupure réseau (dashboard=${dashPendantPanne.status}, analyse=${analysePendantPanne.status})`,
      { severite: "haute" },
    );
  }

  // Rétablissement réseau : vider les pannes restantes et vérifier que tout repart
  if (fauxMotion) fauxMotion.pannes.length = 0;
  if (cerveauService?.etat?.pannes) cerveauService.etat.pannes.length = 0;
  const dashApresReprise = await api("GET", "/api/dashboard?frais=1");
  const analyseApresReprise = await api("POST", "/api/capture/analyser", { texte: "lait, café" });
  const repriseOk = dashApresReprise.ok && analyseApresReprise.ok;

  collecteur.enregistrerIndicateur("capturesTraitees", captures.length);
  collecteur.enregistrerIndicateur("routageCapture", bilanRoutage);
  collecteur.enregistrerIndicateur("coursesEnregistrees", coursesEnregistrees);
  collecteur.enregistrerIndicateur("ideesEnIncubateur", ideesEnIncubateur);
  collecteur.enregistrerIndicateur("rappelsEnregistres", rappelsEnregistres);
  collecteur.enregistrerIndicateur("tachesSansDureeCreees", tachesSansDureeCreees);
  collecteur.enregistrerIndicateur("surchargeDetectee", surchargeDetectee);
  collecteur.enregistrerIndicateur("nbMenacesSurcharge", menacees.length);
  collecteur.enregistrerIndicateur("soulagerV2Disponible", Boolean(soulagement));
  collecteur.enregistrerIndicateur("serveurSurvitCoupureReseau", serveurSurvitPanne);
  collecteur.enregistrerIndicateur("repriseReseauOk", repriseOk);

  const resume = collecteur.resumer();
  const ok =
    resume.api.erreurs5xx === 0 &&
    bilanRoutage.precisionPct >= 90 &&
    bilanRoutage.pollutionAgenda === 0 &&
    ideesEnIncubateur === 15 &&
    surchargeDetectee &&
    serveurSurvitPanne &&
    repriseOk;

  return { ok, resume, bilanRoutage, surchargeDetectee, repriseOk };
}
