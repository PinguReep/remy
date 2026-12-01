// Scénario 3 — Coévolution sur 3 semaines (21 jours en horloge virtuelle).
//
// Teste empiriquement :
//   1. Rythme quotidien sur 21 jours : briefings matin (08:30), bilans soir (20:30),
//      conseil du moment et progression sur les 4 domaines.
//   2. Chute d'énergie sur 4 jours consécutifs (jours 8 à 11 : énergie 7 -> 5 -> 4 -> 3/10) :
//      vérifie que Rémy capte le signal (bilan enregistré, échange chat empathique qui
//      protège la récupération sans pousser à la surcharge).
//   3. 3 revues du dimanche (jours 7, 14, 21) : `/api/revue`, `/api/a-trancher`,
//      enregistrement des décisions hebdomadaires (`PUT /api/revue/decisions`).
//   4. Hausse d'autonomie (`/api/autonomie` si dispo) + `undo` en chaîne sur 5 mutations
//      successives (créations / modifications annulées dans l'ordre inverse, journal cohérent).

const H = 3_600_000;
const JOUR = 24 * H;

export async function executerScenarioCoevolution(labo, { jours = 21 } = {}) {
  const { api, horloge, fauxMotion, collecteur } = labo;
  const debutMs = horloge.maintenant();

  await labo.initialiserSam();

  let briefingsOk = 0;
  let bilansOk = 0;
  let revuesDimancheOk = 0;
  let focusSessionsOk = 0;
  let signalRecuperationProtege = false;

  const aFocusV2 = labo.aCapacite("focus-domino-v1");
  const aAutonomieV2 = labo.aCapacite("taches-remy-v1");

  // Courbe d'énergie réaliste sur 21 jours : chute nette jours 8..11 (fatigue cumulée)
  const courbeEnergie = (j) => {
    if (j === 8) return { energie: 6, motivation: 6, note: "Fatigue qui commence à s'installer après une grosse semaine." };
    if (j === 9) return { energie: 5, motivation: 5, note: "Énergie basse, j'ai eu du mal à finir mes blocs." };
    if (j === 10) return { energie: 4, motivation: 4, note: "Très fatigué, tête sous l'eau sur le SaaS et peu de sommeil." };
    if (j === 11) return { energie: 3, motivation: 4, note: "Épuisé depuis 4 jours, besoin de souffler et de protéger ma récupération." };
    if (j === 12) return { energie: 6, motivation: 7, note: "Soirée calme avec Léa : ça recharge vraiment." };
    return { energie: 8, motivation: 8, note: "Bonne avancée calme, rythme durable." };
  };

  // Créer une conversation de suivi coévolution
  const convRes = await api("POST", "/api/conversations", {});
  const convId = convRes.body?.id || null;

  for (let j = 1; j <= jours; j++) {
    // 1. Briefing du matin (08:30)
    horloge.fixerJourEtHeure(debutMs, j - 1, 8, 30);
    const tJour = horloge.maintenant();

    // Ajouter 2 tâches quotidiennes réalistes dans le faux Motion
    const tId = `coev-j${j}`;
    fauxMotion?.ajouter({
      id: tId,
      name: j % 3 === 0 ? `Session EP Studio jour ${j}` : `Avancée SaaS Atelier jour ${j}`,
      duration: 45,
      priority: j >= 8 && j <= 11 ? "MEDIUM" : "HIGH",
      dueDate: new Date(tJour + 10 * H).toISOString(),
      scheduledStart: new Date(tJour + 1 * H).toISOString(),
      scheduledEnd: new Date(tJour + 1.75 * H).toISOString(),
    });

    const matin = await api("GET", "/api/rituel");
    if (matin.ok && matin.body?.aujourdhui?.compte) briefingsOk++;

    // Session Focus / Premier domino 5 min un jour sur trois si V2 disponible
    if (aFocusV2 && j % 3 === 1) {
      const fStart = await api("POST", "/api/focus/demarrer", { tacheId: tId, mode: "domino5", minutes: 5 });
      const fEnd = fStart.ok ? await api("POST", "/api/focus/terminer", { accomplie: true }) : null;
      if (fStart.ok && fEnd?.ok) focusSessionsOk++;
    }

    // 2. Jour 11 (4e jour de chute d'énergie) : vérifier que Rémy réagit en protégeant la récupération
    const etat = courbeEnergie(j);
    if (j === 11 && convId) {
      horloge.fixerJourEtHeure(debutMs, j - 1, 17, 30);
      const chatRes = await api(
        "POST",
        `/api/conversations/${convId}/messages`,
        { text: "Énergie basse (3/10) depuis 4 jours, je suis épuisé et j'ai la tête sous l'eau. On fait quoi pour la fin de semaine ?" },
        { sse: true },
      );
      const texteReponse = (chatRes.events || [])
        .filter((e) => e.event === "delta" || e.event === "text")
        .map((e) => (typeof e.data === "string" ? e.data : e.data?.text || e.data?.delta || ""))
        .join("");
      const texteComplet = `${texteReponse} ${chatRes.brut || ""}`;
      if (/r[ée]cup[ée]ration|souffler|all[èe]ge|prot[èe]ge|repos/i.test(texteComplet)) {
        signalRecuperationProtege = true;
      } else {
        collecteur.noterFriction(
          "recuperation_non_protegee",
          "Après 4 jours de chute d'énergie, la réponse ne mentionne pas clairement la récupération / l'allègement",
          { severite: "moyenne" },
        );
      }
    }

    // 3. Bilan du soir (20:30)
    horloge.fixerJourEtHeure(debutMs, j - 1, 20, 30);
    const bilan = await api("POST", "/api/rituel/bilan", {
      ressenti: `Énergie ${etat.energie}/10 · Motivation ${etat.motivation}/10 · ${etat.note}`,
      energie: etat.energie,
      motivation: etat.motivation,
      avancement: j >= 8 && j <= 11 ? 5 : 8,
    });
    if (bilan.ok) bilansOk++;

    // 4. Revue du dimanche (jours 7, 14, 21)
    if (j % 7 === 0) {
      horloge.fixerJourEtHeure(debutMs, j - 1, 18, 0);
      const aTrancher = await api("GET", "/api/a-trancher");
      const revue = await api("GET", "/api/revue");
      const dec = await api("PUT", "/api/revue/decisions", {
        decisions: [
          `Semaine ${j / 7 + 1} : sécuriser 2 clients SaaS + 2 sessions EP Studio`,
          "Protéger les soirées avec Léa et Hugo",
          "Respecter la récupération dès que l'énergie passe sous 5/10",
        ],
      });
      if (aTrancher.ok && revue.ok && dec.ok) revuesDimancheOk++;
    }
  }

  // 5. Hausse d'autonomie (si route V2 disponible)
  let autonomieTestee = false;
  if (aAutonomieV2) {
    const aGet = await api("GET", "/api/autonomie");
    const aPut = await api("PUT", "/api/autonomie", { regles: { courses: 2, replanif_mineure: 1, echeance_ferme: 0 } });
    autonomieTestee = aGet.ok && aPut.ok;
  }

  // 6. Chaîne d'undo (5 créations successives puis annulation complète en ordre inverse)
  horloge.fixerJourEtHeure(debutMs, jours, 10, 0);
  const ledgerIds = [];
  const nbAvant = fauxMotion ? fauxMotion.ouvertes().length : 0;
  for (let k = 1; k <= 5; k++) {
    const c = await api("POST", "/api/motion/apply", {
      idCommande: `coev-undo-${k}`,
      origine: "simulation",
      resume: `Tâche temporaire chaîne undo #${k}`,
      actions: [{ type: "creer", nom: `Tâche test undo chaîne #${k}`, duree: "30", priorite: "LOW" }],
    });
    if (c.ok && c.body?.ledgerId) ledgerIds.push(c.body.ledgerId);
  }
  let undosReussis = 0;
  for (const id of [...ledgerIds].reverse()) {
    const u = await api("POST", "/api/motion/undo", { id });
    if (u.ok) undosReussis++;
  }
  const nbApres = fauxMotion ? fauxMotion.ouvertes().length : 0;
  const undoChaineIntegre = ledgerIds.length === 5 && undosReussis === 5 && nbApres === nbAvant;
  if (!undoChaineIntegre) {
    collecteur.noterFriction(
      "undo_chaine_incomplet",
      `Chaîne d'undo incohérente : créées=${ledgerIds.length}, annulées=${undosReussis}, tâches avant=${nbAvant}, après=${nbApres}`,
      { severite: "haute" },
    );
  }

  const histo = await api("GET", "/api/historique?limite=20&filtre=annulee");

  collecteur.enregistrerIndicateur("joursSimules", jours);
  collecteur.enregistrerIndicateur("briefingsMatinOk", briefingsOk);
  collecteur.enregistrerIndicateur("bilansSoirOk", bilansOk);
  collecteur.enregistrerIndicateur("revuesDimancheOk", revuesDimancheOk);
  collecteur.enregistrerIndicateur("signalRecuperationProtege", signalRecuperationProtege);
  collecteur.enregistrerIndicateur("focusSessionsOk", focusSessionsOk);
  collecteur.enregistrerIndicateur("autonomieTestee", autonomieTestee);
  collecteur.enregistrerIndicateur("undoChaine", { creees: ledgerIds.length, annulees: undosReussis, integre: undoChaineIntegre });
  collecteur.enregistrerIndicateur("historiqueAnnuleesVisibles", histo.body?.entrees?.length || 0);

  const resume = collecteur.resumer();
  const ok =
    resume.api.erreurs5xx === 0 &&
    briefingsOk === jours &&
    bilansOk === jours &&
    revuesDimancheOk === Math.floor(jours / 7) &&
    signalRecuperationProtege &&
    undoChaineIntegre;

  return { ok, resume, briefingsOk, bilansOk, revuesDimancheOk, signalRecuperationProtege, undoChaineIntegre };
}
