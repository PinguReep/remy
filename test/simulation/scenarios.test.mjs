// Tests d'intégration end-to-end des 3 scénarios empiriques contre une vraie
// instance isolée de server.js + faux cerveau local + horloge virtuelle.

import test from "node:test";
import assert from "node:assert/strict";
import { demarrerLabo } from "../../scripts/simulation/lancer-labo.mjs";
import { executerScenarioEntrepreneur } from "../../scripts/simulation/scenario-entrepreneur.mjs";
import { executerScenarioChaosSurcharge } from "../../scripts/simulation/scenario-chaos-surcharge.mjs";
import { executerScenarioCoevolution } from "../../scripts/simulation/scenario-coevolution-3semaines.mjs";

test("Scénario 1 — Entrepreneur (4 domaines, 160 tâches, retard 45 min, RDV imprévu, routine manquée)", async () => {
  const labo = await demarrerLabo({ port: 0, cerveau: "mock", latenceCerveauMs: 2, nom: "test-entrepreneur" });
  try {
    const res = await executerScenarioEntrepreneur(labo, { nombreTaches: 160, graine: 42 });
    assert.equal(res.resume.api.erreurs5xx, 0, "aucune erreur 5xx attendue");
    assert.equal(res.resume.indicateurs.nombreTachesChargees, 160);
    assert.equal(res.resume.indicateurs.bloqueeProposeeATort, false, "aucune tâche bloquée ne doit être proposée");
    assert.equal(res.stabilite.epinglesCassees, 0, "la session studio sanctuarisée reste intacte");
    assert.equal(res.routineDetectee, true, "la routine compta manquée du lundi doit être détectée");
    assert.equal(res.undoOk, true, "l'undo du retard doit réussir");
    assert.equal(res.ok, true);
  } finally {
    await labo.fermer();
  }
});

test("Scénario 2 — Chaos & Surcharge (30 captures, 15 idées 1h du matin -> Incubateur, 130% charge, coupure réseau)", async () => {
  const labo = await demarrerLabo({ port: 0, cerveau: "mock", latenceCerveauMs: 2, nom: "test-chaos" });
  try {
    const res = await executerScenarioChaosSurcharge(labo);
    assert.equal(res.resume.api.erreurs5xx, 0, "aucune erreur 5xx sur le parcours normal");
    assert.equal(res.bilanRoutage.total, 30);
    assert.ok(res.bilanRoutage.precisionPct >= 95, `précision attendue >= 95 %, obtenue ${res.bilanRoutage.precisionPct} %`);
    assert.equal(res.bilanRoutage.pollutionAgenda, 0, "0 course ou idée ne doit polluer l'agenda");
    assert.equal(res.resume.indicateurs.ideesEnIncubateur, 15, "les 15 idées nocturnes doivent finir dans l'Incubateur");
    assert.equal(res.surchargeDetectee, true, "la surcharge 130 % doit être détectée");
    assert.equal(res.resume.indicateurs.serveurSurvitCoupureReseau, true, "le serveur doit survivre proprement à la coupure réseau");
    assert.equal(res.repriseOk, true, "la reprise après coupure réseau doit réussir");
    assert.equal(res.ok, true);
  } finally {
    await labo.fermer();
  }
});

test("Scénario 3 — Coévolution 3 semaines (21 jours, chute énergie 4 j, 3 revues dimanche, undo en chaîne)", async () => {
  const labo = await demarrerLabo({ port: 0, cerveau: "mock", latenceCerveauMs: 2, nom: "test-coevolution" });
  try {
    const res = await executerScenarioCoevolution(labo, { jours: 21 });
    assert.equal(res.resume.api.erreurs5xx, 0, "aucune erreur 5xx sur 21 jours");
    assert.equal(res.briefingsOk, 21);
    assert.equal(res.bilansOk, 21);
    assert.equal(res.revuesDimancheOk, 3);
    assert.equal(res.signalRecuperationProtege, true, "Rémy doit protéger la récupération après 4 jours de chute d'énergie");
    assert.equal(res.undoChaineIntegre, true, "la chaîne de 5 undo doit restaurer exactement l'état initial");
    assert.equal(res.ok, true);
  } finally {
    await labo.fermer();
  }
});
