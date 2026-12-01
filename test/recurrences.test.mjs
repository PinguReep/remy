// Tests des récurrences RRULE (`recurrences-v1`) :
//   - parsing RRULE `DAILY|WEEKLY|MONTHLY` (`INTERVAL`, `BYDAY`, `BYMONTHDAY`, `UNTIL`, `COUNT`) ;
//   - sur 52 semaines d'une année complète, chacune des 52 occurrences hebdomadaires
//     est créée une seule fois, même après 10 matérialisations répétées ;
//   - hebdomadaire du lundi ratée : mardi elle reste ouverte et est planifiée en rattrapage,
//     puis l'occurrence suivante revient le lundi suivant ;
//   - quotidienne ratée hier : aujourd'hui une seule occurrence ouverte (pas d'empilement).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

console.log = () => {};
console.warn = () => {};

const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "remy-recurrences-test-"));
for (const v of [
  "REMY_VAULT",
  "UPSTASH_REDIS_REST_URL",
  "KV_REST_API_URL",
  "APP_PASSWORD",
  "APP_PASSWORD_HASH",
  "VERCEL",
  "MOTION_API_KEY",
]) {
  delete process.env[v];
}
process.env.REMY_DATA_DIR = dossier;
process.env.REMY_ENV = "test";
process.env.REMY_SOURCE_TACHES = "remy";
process.env.REMY_SOURCE_AGENDA = "remy";
process.env.TZ = "Europe/Paris";

const { fermer, db } = await import("../lib/db.js");
const {
  parserRrule,
  creerRecurrence,
  materialiserRecurrences,
  ajouterJoursISO,
} = await import("../lib/recurrentes-remy.js");
const { construireEntreePlan, appelerWorker, arreterPlanWorker } = await import("../lib/plan.js");

test.after(async () => {
  delete process.env.REMY_SOURCE_TACHES;
  delete process.env.REMY_SOURCE_AGENDA;
  await arreterPlanWorker();
  fermer();
  fs.rmSync(dossier, { recursive: true, force: true });
});

test("parserRrule : DAILY, WEEKLY, MONTHLY, BYDAY, BYMONTHDAY, INTERVAL, UNTIL, COUNT", () => {
  const r1 = parserRrule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=10");
  assert.equal(r1.freq, "WEEKLY");
  assert.equal(r1.interval, 2);
  assert.deepEqual(r1.byday, ["monday", "thursday"]);
  assert.equal(r1.count, 10);

  const r2 = parserRrule("RRULE:FREQ=MONTHLY;BYMONTHDAY=15;UNTIL=20271231");
  assert.equal(r2.freq, "MONTHLY");
  assert.deepEqual(r2.bymonthday, [15]);
  assert.equal(r2.until, "2027-12-31");

  const r3 = parserRrule({ frequence: "quotidienne", intervalle: 1 });
  assert.equal(r3.freq, "DAILY");
});

test("52 lundis sur une année complète : 52 occurrences uniques créées, zéro doublon sur 10 recalculs", () => {
  const rec = creerRecurrence({
    titre: "Compta & factures hebdo",
    duree_min: 45,
    priorite: "HIGH",
    horaire: "travail",
    rrule: "FREQ=WEEKLY;BYDAY=MO",
    heure_preferee: "09:30",
    depart_jour: "2026-01-05", // Premier lundi de 2026
  });

  // Simuler les 52 semaines de l'année 2026
  let jour = "2026-01-05";
  for (let sem = 0; sem < 52; sem++) {
    const midi = Date.parse(`${jour}T11:00:00Z`);
    // Le premier lundi, répéter 10 fois d'affilée pour prouver l'idempotence absolue
    const repetitions = sem === 0 ? 10 : 2;
    for (let k = 0; k < repetitions; k++) {
      materialiserRecurrences({ maintenant: midi, horizonJours: 7, tz: "Europe/Paris" });
    }
    // Marquer l'occurrence du lundi courant comme terminée le soir
    db()
      .prepare("UPDATE taches SET etat = 'faite', faite_a = ? WHERE recurrence_id = ? AND occurrence = ?")
      .run(midi + 6 * 3600_000, rec.id, jour);
    jour = ajouterJoursISO(jour, 7);
  }

  // Compter strictement les occurrences de l'année 2026 (les 52 lundis du 2026-01-05 au 2026-12-28)
  const lignes2026 = db()
    .prepare(
      "SELECT occurrence, COUNT(*) AS n FROM taches WHERE recurrence_id = ? AND occurrence >= '2026-01-05' AND occurrence <= '2026-12-28' GROUP BY occurrence ORDER BY occurrence",
    )
    .all(rec.id);

  assert.equal(lignes2026.length, 52, "exactement 52 lundis distincts matérialisés en 2026");
  assert.ok(lignes2026.every((l) => l.n === 1), "aucun doublon sur aucun des 52 lundis");
});

test("rattrapage d'une hebdomadaire ratée lundi : placée mardi matin, puis revient le lundi suivant", async () => {
  const rec = creerRecurrence({
    titre: "Revue pipeline SaaS",
    duree_min: 30,
    priorite: "HIGH",
    horaire: "travail",
    rrule: "FREQ=WEEKLY;BYDAY=MO",
    depart_jour: "2026-11-02", // Lundi 2 novembre 2026
  });

  // Lundi 2 nov : matérialisée mais Sam ne la coche pas
  const lundiMatin = Date.parse("2026-11-02T08:00:00Z");
  materialiserRecurrences({ maintenant: lundiMatin, horizonJours: 10, tz: "Europe/Paris" });

  // Mardi 3 nov à 09:00 Paris (08:00Z) : elle est toujours ouverte et doit être planifiée dès mardi !
  const mardiMatin = Date.parse("2026-11-03T08:00:00Z");
  const ctxMardi = await construireEntreePlan({ maintenant: mardiMatin, tz: "Europe/Paris" });
  const planMardi = await appelerWorker("planifier", { entree: ctxMardi.entree });

  const occLundi = db()
    .prepare("SELECT id FROM taches WHERE recurrence_id = ? AND occurrence = '2026-11-02'")
    .get(rec.id);
  const occLundiSuivant = db()
    .prepare("SELECT id FROM taches WHERE recurrence_id = ? AND occurrence = '2026-11-09'")
    .get(rec.id);
  assert.ok(occLundi, "occurrence du lundi 2 nov présente");
  assert.ok(occLundiSuivant, "occurrence du lundi suivant 9 nov présente");

  const pRattrapage = planMardi.placements.find((p) => p.id === occLundi.id);
  const pSuivante = planMardi.placements.find((p) => p.id === occLundiSuivant.id);
  assert.ok(pRattrapage, "l'hebdomadaire ratée lundi est bien placée en rattrapage mardi");
  const jourRattrapage = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(pRattrapage.debut));
  assert.equal(jourRattrapage, "2026-11-03", "placée dès le mardi 3 novembre");

  assert.ok(pSuivante, "l'occurrence suivante est planifiée");
  const jourSuivante = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(pSuivante.debut));
  assert.equal(jourSuivante, "2026-11-09", "la suivante reste calée au lundi 9 novembre");
});

test("quotidienne ratée la veille : non empilée (une seule occurrence ouverte active aujourd'hui)", () => {
  const recQ = creerRecurrence({
    titre: "Étirements 15 min",
    duree_min: 15,
    priorite: "MEDIUM",
    horaire: "perso",
    rrule: "FREQ=DAILY",
    depart_jour: "2026-11-02",
  });

  // Lundi 2 nov, mardi 3 nov, mercredi 4 nov sans jamais cocher
  materialiserRecurrences({ maintenant: Date.parse("2026-11-02T08:00:00Z"), horizonJours: 2, tz: "Europe/Paris" });
  materialiserRecurrences({ maintenant: Date.parse("2026-11-03T08:00:00Z"), horizonJours: 2, tz: "Europe/Paris" });
  materialiserRecurrences({ maintenant: Date.parse("2026-11-04T08:00:00Z"), horizonJours: 2, tz: "Europe/Paris" });

  // Les occurrences passées non faites ('2026-11-02', '2026-11-03') ne restent pas en 'a_faire' !
  const ouvertesAvantOuAujourdhui = db()
    .prepare(
      "SELECT occurrence, etat FROM taches WHERE recurrence_id = ? AND occurrence <= '2026-11-04' AND etat = 'a_faire'",
    )
    .all(recQ.id);
  assert.equal(ouvertesAvantOuAujourdhui.length, 1, "pas d'empilement des quotidiennes ratées des jours passés");
  assert.equal(ouvertesAvantOuAujourdhui[0].occurrence, "2026-11-04");
});
