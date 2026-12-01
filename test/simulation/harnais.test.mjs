// Tests unitaires et d'isolation du harnais de simulation (horloge virtuelle,
// faux cerveau OpenAI + relais strict, collecteur de métriques, étanchéité labo).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { creerControleurHorloge } from "../../scripts/simulation/horloge-virtuelle.mjs";
import { demarrerFauxCerveau, demarrerRelaisStrict, classifierCaptureSimulee } from "../../scripts/simulation/faux-cerveau.mjs";
import {
  CollecteurMetriques,
  calculerStabilitePlan,
  calculerEcheancesFermes,
  evaluerRoutageCapture,
} from "../../scripts/simulation/mesurer.mjs";
import { demarrerLabo } from "../../scripts/simulation/lancer-labo.mjs";

test("horloge virtuelle : fixation, avance et calcul Europe/Paris", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "remy-sim-horloge-"));
  try {
    const fichier = path.join(tmp, "horloge.json");
    const base = Date.parse("2026-12-07T08:00:00Z"); // lundi 09:00 Paris (UTC+1)
    const h = creerControleurHorloge(fichier, base, { vitesse: 0 });
    assert.equal(h.maintenant(), base);
    h.avancer(45 * 60_000);
    assert.equal(h.maintenant(), base + 45 * 60_000);
    // Passer au lendemain 01:12 heure de Paris = 00:12 UTC en hiver
    const nuit = h.fixerJourEtHeure(base, 1, 1, 12);
    assert.equal(new Date(nuit).toISOString(), "2026-12-08T00:12:00.000Z");
    const lu = JSON.parse(fs.readFileSync(fichier, "utf8"));
    assert.equal(lu.now, nuit);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("faux cerveau : routage précis des courses, idées, rappels, RDV et tâches", () => {
  const c1 = classifierCaptureSimulee('Contexte : {"aujourdhui":"2026-12-07"}\n\nCe que Sam a dit :\ntomates, lait, œufs');
  assert.equal(c1.elements[0].nature, "liste");
  assert.deepEqual(c1.elements[0].articles, ["tomates", "lait", "œufs"]);

  const c2 = classifierCaptureSimulee('Contexte : {"aujourdhui":"2026-12-07"}\n\nCe que Sam a dit :\nIdée : lancer une newsletter pour artisans');
  assert.ok(["note", "idee"].includes(c2.elements[0].nature));

  const c3 = classifierCaptureSimulee('Contexte : {"aujourdhui":"2026-12-07"}\n\nCe que Sam a dit :\nDîner avec Léa demain');
  assert.equal(c3.elements[0].nature, "rendez-vous");
  assert.equal(c3.elements[0].question, "À quelle heure ?");

  const c4 = classifierCaptureSimulee('Contexte : {"aujourdhui":"2026-12-07"}\n\nCe que Sam a dit :\nRappelle-moi de vérifier le contrat');
  assert.equal(c4.elements[0].nature, "rappel");
});

test("relais OpenAI strict : retire chat_template_kwargs et reasoning_effort", async () => {
  let corpsRecu = null;
  const cible = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      if (req.url.endsWith("/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "hermes-fast" }] }));
      }
      corpsRecu = JSON.parse(b || "{}");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "r1",
          object: "chat.completion",
          model: corpsRecu.model,
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        }),
      );
    });
  });
  await new Promise((r) => cible.listen(0, "127.0.0.1", r));
  const relais = await demarrerRelaisStrict({
    cibleUrl: `http://127.0.0.1:${cible.address().port}/v1`,
    modeleForce: "hermes-fast",
    strictOpenAI: true,
  });
  try {
    const r = await fetch(`${relais.url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "ancien",
        messages: [{ role: "user", content: "salut" }],
        chat_template_kwargs: { enable_thinking: true },
        reasoning_effort: "high",
      }),
    });
    assert.equal(r.status, 200);
    assert.equal(corpsRecu.model, "hermes-fast");
    assert.equal("chat_template_kwargs" in corpsRecu, false);
    assert.equal("reasoning_effort" in corpsRecu, false);
  } finally {
    await relais.fermer();
    await new Promise((r) => cible.close(r));
  }
});

test("collecteur de métriques : stabilité, échéances fermes, routage et rapport", () => {
  const t0 = Date.parse("2026-12-07T08:00:00Z");
  const avant = [
    { id: "a", debut: t0, epingle: true },
    { id: "b", debut: t0 + 3_600_000 },
    { id: "c", debut: t0 + 7_200_000 },
  ];
  const apres = [
    { id: "a", debut: t0, epingle: true },
    { id: "b", debut: t0 + 5_400_000 }, // +30 min
    { id: "c", debut: t0 + 7_200_000 },
  ];
  const stab = calculerStabilitePlan(avant, apres);
  assert.equal(stab.comparees, 3);
  assert.equal(stab.deplacees, 1);
  assert.equal(stab.epinglesCassees, 0);
  assert.equal(stab.decalageMedianMin, 30);

  const ech = calculerEcheancesFermes(
    [
      { id: "a", echeanceType: "ferme", dueDate: new Date(t0 + 4_000_000).toISOString() },
      { id: "b", echeanceType: "ferme", dueDate: new Date(t0 + 4_000_000).toISOString() },
    ],
    [
      { id: "a", fin: t0 + 3_600_000 },
      { id: "b", fin: t0 + 7_200_000 },
    ],
  );
  assert.equal(ech.totalFermes, 2);
  assert.equal(ech.tenues, 1);
  assert.equal(ech.cassees, 1);
  assert.equal(ech.tauxTenuesPct, 50);

  const routage = evaluerRoutageCapture([
    { id: "1", attendu: "liste", observe: "liste" },
    { id: "2", attendu: "incubateur", observe: "note" },
    { id: "3", attendu: "incubateur", observe: "tache", texte: "Idée mal classée" },
  ]);
  assert.equal(routage.corrects, 2);
  assert.equal(routage.pollutionAgenda, 1);

  const col = new CollecteurMetriques("test-unit");
  col.enregistrerAppel({ methode: "GET", chemin: "/api/dashboard?frais=1", status: 200, ms: 18 });
  col.enregistrerIndicateur("stabilite", stab);
  const md = col.genererRapportMarkdown();
  assert.match(md, /Rapport de simulation — test-unit/);
  assert.match(md, /Appels API/);
});

test("lancer-labo : instance 100 % isolée dans %TEMP% avec horloge virtuelle synchronisée", async () => {
  const debut = Date.parse("2026-12-07T08:00:00Z");
  const labo = await demarrerLabo({ port: 0, cerveau: "mock", debutMs: debut, vitesseHorloge: 0, nom: "isolation" });
  const temp = labo.dossierTemp;
  try {
    assert.ok(temp.startsWith(os.tmpdir()));
    assert.notEqual(labo.port, 3000);
    const d1 = await labo.api("GET", "/api/dashboard");
    assert.equal(d1.status, 200);
    assert.ok(Math.abs(d1.body.maintenant - debut) < 5000, "le serveur doit lire l'horloge virtuelle");

    // Avancer de 3 jours : le serveur voit immédiatement la nouvelle date
    labo.horloge.avancer(3 * 86_400_000);
    await new Promise((r) => setTimeout(r, 20));
    const d2 = await labo.api("GET", "/api/dashboard");
    assert.equal(d2.status, 200);
    assert.ok(Math.abs(d2.body.maintenant - (debut + 3 * 86_400_000)) < 5000, "l'horloge avancée doit être vue par server.js");
  } finally {
    await labo.fermer();
  }
  assert.equal(fs.existsSync(temp), false, "le dossier temporaire doit être supprimé à la fermeture");
});

test("faux cerveau : supporte stream SSE, non-stream et injection de pannes", async () => {
  const fc = await demarrerFauxCerveau({ latenceMs: 0 });
  try {
    const m = await fetch(`${fc.url}/models`).then((r) => r.json());
    assert.equal(m.data[0].id, "Sim-DeepSeek-Flash");

    fc.etat.pannes.push({ code: 503, fois: 1 });
    const rPanne = await fetch(`${fc.url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] }),
    });
    assert.equal(rPanne.status, 503);

    const rStream = await fetch(`${fc.url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "bonjour" }] }),
    });
    assert.equal(rStream.status, 200);
    const sse = await rStream.text();
    assert.match(sse, /data: \[DONE\]/);
  } finally {
    await fc.fermer();
  }
});
