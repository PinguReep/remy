// Tests de l'agenda natif Rémy (`agenda-remy-v1`) et du flux `.ics` :
//   - CRUD via `/api/google/apply` + annulation complète `/api/google/undo` ;
//   - RDV jeudi 14 h décale le bloc de jeudi après-midi sans bouger ce qui précède ;
//   - événement `occupe: false` laisse le planificateur travailler dessus ;
//   - fuseau IANA & passage à l'heure d'hiver : 9 h à Paris le 24 oct ET le 31 oct
//     indépendamment du TZ système ;
//   - journée entière du 3 au 5 inclus (fin exclusive le 6) visible 3, 4, 5 et pas 6 ;
//   - flux `GET /api/agenda.ics?cle=...` + rotation `POST /api/agenda/ics-cle`.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

console.log = () => {};
console.warn = () => {};

const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "remy-agenda-test-"));
for (const v of [
  "REMY_VAULT",
  "UPSTASH_REDIS_REST_URL",
  "KV_REST_API_URL",
  "APP_PASSWORD",
  "APP_PASSWORD_HASH",
  "VERCEL",
  "MOTION_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
]) {
  delete process.env[v];
}
process.env.REMY_DATA_DIR = dossier;
process.env.REMY_ENV = "test";

const { routeApi } = await import("../lib/routes.js");
const { fermer, db } = await import("../lib/db.js");
const { arreterPlanWorker, construireEntreePlan, appelerWorker } = await import("../lib/plan.js");
const { appliquerAgendaRemy, periode, lireJetonIcs } = await import("../lib/agenda-remy.js");
const { journee } = await import("../lib/dashboard.js");

const serveur = http.createServer(async (req, res) => {
  if (!(await routeApi(req, res))) {
    res.statusCode = 404;
    res.end("{}");
  }
});
await new Promise((r) => serveur.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${serveur.address().port}`;

async function api(methode, chemin, corps) {
  const r = await fetch(`${base}${chemin}`, {
    method: methode,
    headers: {
      Origin: base,
      ...(corps !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: corps !== undefined ? JSON.stringify(corps) : undefined,
  });
  const ct = r.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await r.json().catch(() => null) : await r.text();
  return { status: r.status, headers: r.headers, body };
}

test.after(async () => {
  await arreterPlanWorker();
  await new Promise((r) => serveur.close(r));
  fermer();
  fs.rmSync(dossier, { recursive: true, force: true });
});

await api("PUT", "/api/reglages", { sourceTaches: "remy", sourceAgenda: "remy", relireGoogle: false });

test("CRUD agenda natif via /api/google/apply et annulation complète via /api/google/undo", async () => {
  const demain10h = new Date(Date.now() + 26 * 3600_000);
  demain10h.setUTCMinutes(0, 0, 0);
  const c = await api("POST", "/api/google/apply", {
    actions: [
      {
        type: "creer",
        titre: "Dentiste Sam",
        debut: demain10h.toISOString(),
        duree: "60",
        lieu: "Lyon 6e",
        rappels: [30],
      },
    ],
  });
  assert.equal(c.status, 200);
  assert.equal(c.body.ok, true);
  const eventId = c.body.results[0].eventId;
  assert.ok(eventId.startsWith("remy-ev-"));

  // Déplacer de +1h puis annuler le déplacement
  const demain11h = new Date(demain10h.getTime() + 3600_000);
  const mod = await api("POST", "/api/google/apply", {
    actions: [{ type: "modifier", id: eventId, titre: "Dentiste Sam", debut: demain11h.toISOString() }],
  });
  assert.equal(mod.status, 200);
  assert.equal(mod.body.ok, true);

  const undoMod = await api("POST", "/api/google/undo", { id: mod.body.ledgerId });
  assert.equal(undoMod.status, 200);
  assert.equal(undoMod.body.ok, true);

  const evsApresUndoMod = periode(demain10h.getTime() - 3600_000, demain10h.getTime() + 4 * 3600_000);
  const retrouve = evsApresUndoMod.find((e) => e.id === eventId);
  assert.equal(Date.parse(retrouve.start.dateTime), demain10h.getTime(), "revenu à 10h00 pile");

  // Supprimer puis annuler la suppression → l'événement revient actif !
  const sup = await api("POST", "/api/google/apply", {
    actions: [{ type: "supprimer", id: eventId, titre: "Dentiste Sam" }],
  });
  assert.equal(sup.status, 200);
  assert.equal(periode(demain10h.getTime() - 3600_000, demain10h.getTime() + 4 * 3600_000).some((e) => e.id === eventId), false);

  const undoSup = await api("POST", "/api/google/undo", { id: sup.body.ledgerId });
  assert.equal(undoSup.status, 200);
  assert.equal(undoSup.body.ok, true);
  assert.equal(periode(demain10h.getTime() - 3600_000, demain10h.getTime() + 4 * 3600_000).some((e) => e.id === eventId), true);

  // Nettoyer cet événement pour les tests suivants
  await api("POST", "/api/google/apply", {
    actions: [{ type: "supprimer", id: eventId, titre: "Dentiste Sam" }],
  });
});

test("un RDV jeudi 14 h décale le bloc de jeudi après-midi mais ne bouge RIEN de ce qui est avant jeudi 14 h", async () => {
  // Lundi 7 décembre 2026 09:00 Paris (08:00 UTC)
  db().prepare("DELETE FROM plans").run();
  const lundi9h = Date.parse("2026-12-07T08:00:00Z");
  await api("POST", "/api/motion/apply", {
    actions: [
      { type: "creer", nom: "Tâche lundi matin", duree: "120", priorite: "HIGH", horaire: "travail" },
      {
        type: "creer",
        nom: "Tâche jeudi après-midi",
        duree: "120",
        priorite: "MEDIUM",
        pas_avant: "2026-12-10",
        horaire: "travail",
      },
    ],
  });
  db().prepare("DELETE FROM plans").run();

  const ctxAvant = await construireEntreePlan({ maintenant: lundi9h, tz: "Europe/Paris" });
  const planAvant = await appelerWorker("planifier", { entree: ctxAvant.entree });
  const avantJeudi14h = Date.parse("2026-12-10T13:00:00Z"); // 14:00 Paris (UTC+1)
  const placementsAvantJeudi = planAvant.placements.filter((p) => p.fin <= avantJeudi14h);
  assert.ok(placementsAvantJeudi.length >= 1);

  // Ajouter un RDV jeudi 10 déc de 14:00 à 16:00 Paris (13:00Z → 15:00Z) et un événement transparent (occupe: false) le lundi matin
  appliquerAgendaRemy([
    {
      type: "creer",
      titre: "Rendez-vous client jeudi",
      debut: "2026-12-10T13:00:00Z",
      fin: "2026-12-10T15:00:00Z",
      occupe: true,
    },
    {
      type: "creer",
      titre: "Météo ensoleillée (transparent)",
      debut: "2026-12-07T08:00:00Z",
      fin: "2026-12-07T11:00:00Z",
      occupe: false,
    },
  ]);

  const ctxApres = await construireEntreePlan({ maintenant: lundi9h, tz: "Europe/Paris" });
  const planApres = await appelerWorker("planifier", { entree: ctxApres.entree });

  for (const pAvant of placementsAvantJeudi) {
    const pApres = planApres.placements.find((x) => x.id === pAvant.id);
    assert.equal(pApres.debut, pAvant.debut, `la tâche ${pAvant.titre} avant jeudi 14h n'a pas bougé d'une minute`);
    assert.equal(pApres.fin, pAvant.fin);
  }

  // Vérifier qu'aucun morceau de jeudi ne chevauche 14h-16h Paris (13:00Z-15:00Z)
  for (const p of planApres.placements) {
    for (const m of p.morceaux) {
      const chevauche = m.debut < Date.parse("2026-12-10T15:00:00Z") && m.fin > Date.parse("2026-12-10T13:00:00Z");
      assert.equal(chevauche, false, `aucun morceau ne chevauche le RDV fixe (${p.titre})`);
    }
  }
});

test("fuseau IANA & passage à l'heure d'hiver : récurrence à 09:00 Europe/Paris reste à 09:00 le 24 oct et le 31 oct même sous TZ=Asia/Tokyo", () => {
  const tzAvant = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    // Samedi 24 oct 2026 à 09:00 Europe/Paris (heure d'été UTC+2 = 07:00Z)
    const [ev] = appliquerAgendaRemy([
      {
        type: "creer",
        titre: "Cours de piano hebdo",
        debut: "2026-10-24T09:00:00+02:00",
        fin: "2026-10-24T10:00:00+02:00",
        tz: "Europe/Paris",
        recurrence: "FREQ=WEEKLY;BYDAY=SA",
      },
    ]);
    assert.ok(ev.ok && ev.eventId);

    const occs = periode(
      Date.parse("2026-10-24T00:00:00Z"),
      Date.parse("2026-11-02T00:00:00Z"),
      { tz: "Europe/Paris" },
    ).filter((x) => x.recurringEventId === ev.eventId || String(x.id).startsWith(ev.eventId));

    assert.equal(occs.length, 2, "deux samedis : 24 oct (été) et 31 oct (hiver)");
    const heureParis = (iso) =>
      new Intl.DateTimeFormat("fr-FR", {
        timeZone: "Europe/Paris",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(iso));

    assert.equal(heureParis(occs[0].start.dateTime), "09:00", "24 oct : 09:00 à Paris (07:00Z)");
    assert.equal(heureParis(occs[1].start.dateTime), "09:00", "31 oct après changement d'heure : toujours 09:00 à Paris (08:00Z) !");
    assert.equal(new Date(occs[0].start.dateTime).toISOString(), "2026-10-24T07:00:00.000Z");
    assert.equal(new Date(occs[1].start.dateTime).toISOString(), "2026-10-31T08:00:00.000Z");
  } finally {
    process.env.TZ = tzAvant || "Europe/Paris";
  }
});

test("journée entière du 3 au 5 décembre inclus (fin exclusive 2026-12-06) : visible les 3, 4 et 5, jamais le 6", () => {
  appliquerAgendaRemy([
    {
      type: "creer",
      titre: "Séminaire Atelier",
      journee: true,
      debut: "2026-12-03",
      fin: "2026-12-06",
    },
  ]);

  const evs = periode(Date.parse("2026-12-01T00:00:00Z"), Date.parse("2026-12-10T00:00:00Z"));
  for (const [jour, attendu] of [
    ["2026-12-02", false],
    ["2026-12-03", true],
    ["2026-12-04", true],
    ["2026-12-05", true],
    ["2026-12-06", false],
  ]) {
    const j = journee({
      taches: [],
      evenements: evs,
      maintenant: Date.parse(`${jour}T11:00:00Z`),
      tz: "Europe/Paris",
    });
    assert.equal(
      j.toute.some((t) => t.titre === "Séminaire Atelier"),
      attendu,
      `présence attendue=${attendu} le ${jour}`,
    );
  }
});

test("flux iCalendar GET /api/agenda.ics?cle=... et rotation POST /api/agenda/ics-cle", async () => {
  // Partir sans clé en base : une sonde non authentifiée avec une fausse clé ne doit JAMAIS créer de jeton !
  db().prepare("DELETE FROM meta WHERE cle = 'agenda.ics_token'").run();
  const sonde = await api("GET", "/api/agenda.ics?cle=sonde-externe-invalide");
  assert.equal(sonde.status, 401);
  assert.equal(lireJetonIcs({ creerSiAbsent: false }), null, "aucun jeton créé par une sonde invalide");

  const sansCle = await api("GET", "/api/agenda.ics");
  assert.equal(sansCle.status, 401);
  assert.equal(lireJetonIcs({ creerSiAbsent: false }), null, "aucun jeton créé sans clé");

  // Dès la première ouverture authentifiée de GET /api/reglages, agendaIcsCle et agendaIcsUrl (?cle=...) sont complets !
  const reglInitial = await api("GET", "/api/reglages");
  assert.equal(reglInitial.status, 200);
  const premiereCle = reglInitial.body.agendaIcsCle;
  assert.ok(typeof premiereCle === "string" && premiereCle.length >= 24);
  assert.equal(reglInitial.body.agendaIcsUrl, `/api/agenda.ics?cle=${encodeURIComponent(premiereCle)}`);

  const infoCle = await api("GET", "/api/agenda/ics-cle");
  assert.equal(infoCle.status, 200);
  assert.equal(infoCle.body.cle, premiereCle);

  const icsRes = await api("GET", `/api/agenda.ics?cle=${encodeURIComponent(premiereCle)}`);
  assert.equal(icsRes.status, 200);
  assert.match(icsRes.headers.get("content-type") || "", /text\/calendar/);
  assert.match(icsRes.body, /BEGIN:VCALENDAR/);
  assert.match(icsRes.body, /BEGIN:VEVENT/);
  assert.match(icsRes.body, /Séminaire Atelier/);
  assert.match(icsRes.body, /END:VCALENDAR/);

  // Rotation du jeton : l'ancienne clé est immédiatement révoquée
  const rot = await api("POST", "/api/agenda/ics-cle", {});
  assert.equal(rot.status, 200);
  assert.notEqual(rot.body.cle, premiereCle);

  const ancienRefuse = await api("GET", `/api/agenda.ics?cle=${encodeURIComponent(premiereCle)}`);
  assert.equal(ancienRefuse.status, 401);

  const nouveauOk = await api("GET", `/api/agenda.ics?cle=${encodeURIComponent(rot.body.cle)}`);
  assert.equal(nouveauOk.status, 200);
  assert.match(nouveauOk.body, /BEGIN:VCALENDAR/);
});
