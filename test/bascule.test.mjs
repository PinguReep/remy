// Tests de la bascule réversible et 100 % lecture seule chez Motion et Google :
//   - faux Motion à 312 tâches (4 pages) + 3 projets : zéro POST/PATCH/DELETE externe ;
//   - refus propre si la liste Motion est tronquée ;
//   - idempotence sur 2 reprises successives ;
//   - `/api/bascule/motion/defaire` retire ce qui n'a pas bougé et préserve les tâches modifiées/créées ;
//   - aller-retour `motion ↔ remy` préserve `dependances_taches` (dont tâches `remy-*`) ;
//   - faux Google Calendar : `GET/POST /api/bascule/google` + `/defaire` + `relireGoogle` lecture seule.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { demarrerFauxMotion } from "./outils/faux-motion.mjs";

console.log = () => {};
console.warn = () => {};

const motion = await demarrerFauxMotion({
  quotaParMinute: 120,
  projets: [
    { id: "proj-saas", name: "SaaS Atelier" },
    { id: "proj-ep", name: "EP Studio" },
    { id: "proj-bougies", name: "Boutique de bougies" },
  ],
});

// Peupler 312 tâches sur 4 pages dans faux-motion
for (let i = 1; i <= 312; i++) {
  motion.ajouter({
    id: `m-task-${i}`,
    name: `Tâche Motion Sam #${i}`,
    duration: i % 5 === 0 ? "REMINDER" : 30,
    priority: i % 4 === 0 ? "HIGH" : "MEDIUM",
    dueDate: new Date(Date.now() + (i % 14 + 1) * 86_400_000).toISOString(),
    deadlineType: i % 10 === 0 ? "HARD" : "SOFT",
    project: {
      id: i % 3 === 0 ? "proj-saas" : i % 3 === 1 ? "proj-ep" : "proj-bougies",
      name: i % 3 === 0 ? "SaaS Atelier" : i % 3 === 1 ? "EP Studio" : "Boutique de bougies",
    },
  });
}

// Faux Google Calendar paginé (2 pages de RDV) + traçage des méthodes HTTP
const requetesGoogle = [];
const rdvGoogle = [
  {
    id: "g-ev-1",
    summary: "Déjeuner Léa",
    location: "Lyon 2e",
    start: { dateTime: new Date(Date.now() + 3 * 3600_000).toISOString() },
    end: { dateTime: new Date(Date.now() + 4 * 3600_000).toISOString() },
  },
  {
    id: "g-ev-2",
    summary: "Point comptable Hugo",
    start: { dateTime: new Date(Date.now() + 26 * 3600_000).toISOString() },
    end: { dateTime: new Date(Date.now() + 27 * 3600_000).toISOString() },
    attendees: [{ email: "hugo@atelier.example", self: false }],
  },
  {
    id: "g-ev-3",
    summary: "Salon artisanal",
    start: { date: "2026-12-10" },
    end: { date: "2026-12-12" },
  },
];

const google = http.createServer((req, res) => {
  const u = new URL(req.url, "http://g");
  requetesGoogle.push({ methode: req.method, chemin: u.pathname + u.search });
  res.setHeader("Content-Type", "application/json");
  if (u.pathname === "/token") {
    return res.end(JSON.stringify({ access_token: "faux-token", expires_in: 3600 }));
  }
  if (/\/events$/.test(u.pathname) && req.method === "GET") {
    const pageToken = u.searchParams.get("pageToken");
    if (!pageToken) {
      return res.end(JSON.stringify({ items: rdvGoogle.slice(0, 2), nextPageToken: "p2" }));
    }
    return res.end(JSON.stringify({ items: rdvGoogle.slice(2) }));
  }
  res.statusCode = 405;
  res.end(JSON.stringify({ error: "écriture interdite pendant la bascule" }));
});
await new Promise((r) => google.listen(0, "127.0.0.1", r));

const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "remy-bascule-test-"));
for (const v of ["REMY_VAULT", "UPSTASH_REDIS_REST_URL", "KV_REST_API_URL", "APP_PASSWORD", "APP_PASSWORD_HASH", "VERCEL"]) {
  delete process.env[v];
}
process.env.REMY_DATA_DIR = dossier;
process.env.REMY_ENV = "test";
process.env.MOTION_API_KEY = "faux-motion-key";
process.env.MOTION_BASE_URL = motion.url;
process.env.GOOGLE_CLIENT_ID = "g-id";
process.env.GOOGLE_CLIENT_SECRET = "g-secret";
process.env.GOOGLE_API_URL = `http://127.0.0.1:${google.address().port}`;
process.env.GOOGLE_TOKEN_URL = `http://127.0.0.1:${google.address().port}/token`;

const store = await import("../lib/store.js");
await store.putGoogleToken({ refresh_token: "r", access_token: "faux-token", expire_a: Date.now() + 3600_000 });
const { routeApi } = await import("../lib/routes.js");
const { fermer } = await import("../lib/db.js");
const { arreterPlanWorker } = await import("../lib/plan.js");
const carnet = await import("../lib/carnet.js");
const { tachesMotion } = await import("../lib/motion.js");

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
  return { status: r.status, body: await r.json().catch(() => null) };
}

test.after(async () => {
  await arreterPlanWorker();
  await new Promise((r) => serveur.close(r));
  await new Promise((r) => google.close(r));
  await motion.fermer();
  fermer();
  fs.rmSync(dossier, { recursive: true, force: true });
});

test("bascule Motion (312 tâches / 4 pages) : aperçu, refus si tronquée, reprise 100 % GET, idempotence, defaire doux et dépendances préservées", async () => {
  motion.requetes.length = 0;

  // 1. Aperçu sans rien modifier
  const apercu = await api("GET", "/api/bascule/motion");
  assert.equal(apercu.status, 200);
  assert.equal(apercu.body.disponible, true);
  assert.equal(apercu.body.tachesMotion, 312);
  assert.equal(apercu.body.projetsMotion, 3);
  assert.equal(apercu.body.sourceActuelle, "motion");
  assert.ok(motion.requetes.every((r) => r.methode === "GET"), "strictement des GET vers Motion");

  // 2. Si la liste dépasse le plafond de pages (ou si une page échoue) → liste tronquée refusée proprement (409)
  const refusTronquee = await api("POST", "/api/bascule/motion", { maxPages: 3 });
  assert.equal(refusTronquee.status, 409);
  assert.match(refusTronquee.body.message, /plafond de pages|tronquée|incomplète|annulée/i);

  // 3. Reprise complète des 312 tâches et 3 projets
  const rep1 = await api("POST", "/api/bascule/motion", {});
  assert.equal(rep1.status, 200, JSON.stringify(rep1.body));
  assert.equal(rep1.body.ok, true);
  assert.equal(rep1.body.tachesImportees, 312);
  assert.equal(rep1.body.projetsImportes, 3);
  assert.equal(rep1.body.sourceTaches, "remy");
  assert.ok(motion.requetes.every((r) => r.methode === "GET"), "aucune écriture externe chez Motion !");

  // 4. Idempotence : rejouer POST /api/bascule/motion ne duplique aucune tâche
  const rep2 = await api("POST", "/api/bascule/motion", {});
  assert.equal(rep2.status, 200);
  assert.equal(rep2.body.tachesImportees, 0);
  assert.equal(rep2.body.dejaLa, 312);

  // 5. Modifier m-task-1 dans Rémy, créer une tâche native remy-neuve, et poser une dépendance entre elles
  const cNeuve = await api("POST", "/api/motion/apply", {
    actions: [
      { type: "modifier", id: "m-task-1", nom: "Tâche Motion Sam #1", priorite: "ASAP" },
      { type: "creer", nom: "Tâche née dans Rémy", duree: "45", priorite: "HIGH" },
    ],
  });
  assert.equal(cNeuve.status, 200);
  const idNeuve = cNeuve.body.results[1].taskId;
  assert.ok(idNeuve.startsWith("remy-"));

  // m-task-2 attend idNeuve (née dans Rémy) ET m-task-1
  const poseDep = await api("PUT", "/api/taches/m-task-2/etat", { bloqueePar: [idNeuve, "m-task-1"] });
  assert.equal(poseDep.status, 200);
  assert.equal(poseDep.body.bloqueePar.length, 2);

  // 6. Défaire la bascule : revient à "motion", retire les 311 non touchées, garde m-task-1 (modifiée) et idNeuve
  const def = await api("POST", "/api/bascule/motion/defaire", { importId: rep1.body.importId });
  assert.equal(def.status, 200);
  assert.equal(def.body.sourceTaches, "motion");
  assert.equal(def.body.retirees, 311);
  assert.equal(def.body.gardees.length, 1, "m-task-1 modifiée par Sam est préservée");

  // 7. Aller-retour motion ↔ remy : relire la liste Motion complète NE lève PAS la dépendance vers idNeuve !
  await tachesMotion({ frais: true });
  const liensActifs = carnet.blocages().par.get("m-task-2") || [];
  assert.equal(liensActifs.length, 2, "les dépendances (y compris vers remy-*) survivent à l'aller-retour Motion !");
  assert.ok(motion.requetes.every((r) => r.methode === "GET"), "toujours 0 écriture vers Motion");
});

test("bascule Google Calendar : 100 % GET, option relireGoogle en lecture seule et /defaire réversible", async () => {
  requetesGoogle.length = 0;

  const apercu = await api("GET", "/api/bascule/google");
  assert.equal(apercu.status, 200);
  assert.equal(apercu.body.disponible, true);
  assert.equal(apercu.body.evenementsGoogle, 3);

  const rep = await api("POST", "/api/bascule/google", { relireGoogle: true });
  assert.equal(rep.status, 200);
  assert.equal(rep.body.ok, true);
  assert.equal(rep.body.evenementsImportes, 3);
  assert.equal(rep.body.sourceAgenda, "remy");
  assert.equal(rep.body.relireGoogle, true);

  // Seul /token est un POST OAuth technique ; vers /calendars/*, 100 % GET !
  const versCalendars = requetesGoogle.filter((r) => r.chemin.includes("/calendars/"));
  assert.ok(versCalendars.length >= 2);
  assert.ok(versCalendars.every((r) => r.methode === "GET"), "100 % GET vers Google Calendar");

  // Ajouter un nouveau RDV externe dans Google après la bascule : grâce à relireGoogle=true, il remonte sur l'accueil !
  rdvGoogle.unshift({
    id: "g-ev-externe-neuf",
    summary: "Appel surprise Léa",
    start: { dateTime: new Date(Date.now() + 2 * 3600_000).toISOString() },
    end: { dateTime: new Date(Date.now() + 3 * 3600_000).toISOString() },
  });
  const dash = await api("GET", "/api/dashboard");
  assert.equal(dash.status, 200);
  assert.ok(
    dash.body.journee.items.some((i) => i.titre === "Appel surprise Léa"),
    "relireGoogle bloque et affiche les nouveaux RDV externes Google en lecture seule",
  );

  // Défaire la bascule Google
  const def = await api("POST", "/api/bascule/google/defaire", { importId: rep.body.importId });
  assert.equal(def.status, 200);
  assert.equal(def.body.sourceAgenda, "google");
  assert.equal(def.body.retires, 3);
});
