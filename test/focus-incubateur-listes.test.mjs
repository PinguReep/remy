// Tests des briques OS de productivité & du routage intelligent Capture/Chat :
//   - Focus & Premier domino 5 min (`/api/focus/*`) + `statsCalibration` (ratio estimé/réel) ;
//   - Incubateur (`/api/incubateur*`) : idées hors planning + promotion en tâche ou projet ;
//   - Listes & articles multi-saisie (`/api/listes/articles*`) : `"tomates, lait, œufs"` ;
//   - Autonomie (`/api/autonomie`) : niveaux `0|1|2` par famille d'actions ;
//   - Capture & Chat intelligents : reclassement courses/idées (zéro tâche de 30 min !)
//     et outils `taches_proposer`, `agenda_proposer`, `plan_simuler`, `plan_soulager`.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

console.log = () => {};
console.warn = () => {};

const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "remy-productivite-test-"));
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
process.env.TZ = "Europe/Paris";

const { routeApi } = await import("../lib/routes.js");
const { fermer, db } = await import("../lib/db.js");
const { arreterPlanWorker } = await import("../lib/plan.js");
const { demarrerFocus, terminerFocus } = await import("../lib/productivite.js");
const { reclasserCaptureDeterministe } = await import("../lib/analyses.js");
const { _outilsClient, _executerOutil } = await import("../lib/providers.js");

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
  fermer();
  fs.rmSync(dossier, { recursive: true, force: true });
});

await api("PUT", "/api/reglages", { sourceTaches: "remy", sourceAgenda: "remy" });

test("Focus & Premier domino 5 min : démarrer, visible dans /api/dashboard, prolonger, terminer et statsCalibration", async () => {
  const c = await api("POST", "/api/motion/apply", {
    actions: [
      {
        type: "creer",
        nom: "Écrire landing SaaS Atelier",
        duree: "30",
        priorite: "HIGH",
        projet: "SaaS Atelier",
        horaire: "travail",
      },
    ],
  });
  const tacheId = c.body.results[0].taskId;

  // Démarrer en mode Premier domino 5 min via HTTP
  const start = await api("POST", "/api/focus/demarrer", { tacheId, mode: "domino5" });
  assert.equal(start.status, 200);
  assert.equal(start.body.session.mode, "domino5");
  assert.equal(start.body.session.prevuMin, 5);
  assert.equal(start.body.session.active, true);

  // Visible dans systeme.focusActif du dashboard
  const dash = await api("GET", "/api/dashboard");
  assert.equal(dash.body.systeme.focusActif?.tacheId, tacheId);

  // Prolonger de 15 min
  const prol = await api("POST", "/api/focus/prolonger", { minutes: 15 });
  assert.equal(prol.status, 200);
  assert.equal(prol.body.session.prevuMin, 20);
  assert.equal(prol.body.session.prolongationsMin, 15);

  // Terminer via HTTP
  const end = await api("POST", "/api/focus/terminer", { accomplie: false });
  assert.equal(end.status, 200);
  assert.equal(end.body.session.active, false);

  // Simuler une session accomplie de 45 min réelles sur une tâche dédiée estimée à 30 min (ratio = 1.5)
  const cCalib = await api("POST", "/api/motion/apply", {
    actions: [
      {
        type: "creer",
        nom: "Calibrer mixage EP",
        duree: "30",
        priorite: "HIGH",
        projet: "EP Studio",
        horaire: "musique",
      },
    ],
  });
  const idCalib = cCalib.body.results[0].taskId;
  const t0 = Date.now() - 45 * 60_000;
  demarrerFocus({ tacheId: idCalib, mode: "focus", minutes: 30 }, { maintenant: t0 });
  const finCalib = terminerFocus({ accomplie: true }, { maintenant: t0 + 45 * 60_000 });
  assert.ok(finCalib.statsCalibration.totalSessions >= 1);
  assert.equal(finCalib.statsCalibration.parHoraire.musique.ratio, 1.5);

  const plan = await api("GET", "/api/plan");
  assert.equal(plan.body.statsCalibration.parHoraire.musique.ratio, 1.5);
});

test("Incubateur : garde les idées hors du planning, promeut en tâche ou projet, et supprime", async () => {
  const ajout1 = await api("POST", "/api/incubateur", {
    titre: "Lancer une box mensuelle de bougies parfumées",
    note: "À explorer cet été avec Léa",
    origine: "capture-nuit",
  });
  assert.equal(ajout1.status, 201);
  const idIdee1 = ajout1.body.item.id;

  const ajout2 = await api("POST", "/api/incubateur", {
    titre: "Album acoustique guitare-voix",
  });
  const idIdee2 = ajout2.body.item.id;

  // Vérifier que les idées sont dans /api/incubateur et PAS dans /api/plan (zéro pollution d'agenda !)
  const liste = await api("GET", "/api/incubateur");
  assert.equal(liste.status, 200);
  assert.equal(liste.body.items.length, 2);

  const plan = await api("GET", "/api/plan?frais=1");
  assert.equal(
    plan.body.placements.some((p) => /box mensuelle|Album acoustique/i.test(p.titre)),
    false,
    "aucune idée de l'incubateur ne prend un créneau dans l'agenda",
  );

  // Promouvoir la 1re idée en tâche planifiée
  const promTache = await api("POST", `/api/incubateur/${idIdee1}/promouvoir`, {
    cible: "tache",
    dureeMin: 45,
    priorite: "MEDIUM",
    horaire: "travail",
  });
  assert.equal(promTache.status, 200);
  assert.equal(promTache.body.cible, "tache");
  assert.ok(promTache.body.tache.id.startsWith("remy-"));

  // Promouvoir la 2e idée en projet
  const promProjet = await api("POST", `/api/incubateur/${idIdee2}/promouvoir`, { cible: "projet" });
  assert.equal(promProjet.status, 200);
  assert.equal(promProjet.body.cible, "projet");

  // L'incubateur actif est maintenant vide (les deux ont été promues)
  const apresProm = await api("GET", "/api/incubateur");
  assert.equal(apresProm.body.items.length, 0);

  // Ajouter et supprimer une 3e idée + déplacement depuis une vieille tâche (depuisTacheId) et categorieVie/projet
  const cVieille = await api("POST", "/api/motion/apply", {
    actions: [{ type: "creer", nom: "Explorer stand marché de Noël", duree: "40" }],
  });
  const idVieille = cVieille.body.results[0].taskId;
  const ajout3 = await api("POST", "/api/incubateur", {
    texte: "Explorer stand marché de Noël",
    categorieVie: "terrain",
    depuisTacheId: idVieille,
  });
  assert.equal(ajout3.status, 201);
  assert.equal(ajout3.body.item.domaine, "terrain");
  assert.equal(ajout3.body.item.texte, "Explorer stand marché de Noël");
  assert.equal(
    db().prepare("SELECT supprimee FROM taches WHERE id = ?").get(idVieille)?.supprimee,
    1,
    "la vieille tâche source est retirée du planning actif quand elle passe dans l'incubateur",
  );
  const del = await api("DELETE", `/api/incubateur/${ajout3.body.item.id}`);
  assert.equal(del.status, 200);
  assert.equal((await api("GET", "/api/incubateur")).body.items.length, 0);
});

test("Listes & articles multi-saisie : POST /api/listes/articles découpe 'tomates, lait, œufs', PATCH et DELETE", async () => {
  const nbTachesAvant = db().prepare("SELECT COUNT(*) AS n FROM taches WHERE supprimee = 0").get().n;

  const post = await api("POST", "/api/listes/articles", {
    liste: "Courses",
    texte: "tomates, lait, œufs",
  });
  assert.equal(post.status, 200);
  assert.equal(post.body.ok, true);
  assert.equal(post.body.ajoutes.length, 3);
  assert.deepEqual(
    post.body.ajoutes.map((a) => a.texte),
    ["tomates", "lait", "œufs"],
  );

  // Dédoublonnage automatique si on renvoie "lait"
  const postDoublon = await api("POST", "/api/listes/articles", {
    liste: "Courses",
    texte: "Lait, beurre demi-sel",
  });
  assert.equal(postDoublon.body.ajoutes.length, 1);
  assert.equal(postDoublon.body.dejaLa.length, 1);

  // Visible dans GET /api/listes
  const getL = await api("GET", "/api/listes");
  assert.equal(getL.status, 200);
  const courses = getL.body.listes.find((l) => l.nom === "Courses");
  assert.ok(courses);
  assert.equal(courses.elements.length, 4);

  // Cocher un article via PATCH /api/listes/articles/:id
  const idTomates = post.body.ajoutes[0].id;
  const patch = await api("PATCH", `/api/listes/articles/${idTomates}`, { fait: true });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.article.fait, true);

  // Supprimer un article via DELETE /api/listes/articles/:id
  const del = await api("DELETE", `/api/listes/articles/${idTomates}`);
  assert.equal(del.status, 200);
  assert.equal((await api("GET", "/api/listes")).body.articles.length, 3);

  // Zéro tâche créée dans le planning !
  const nbTachesApres = db().prepare("SELECT COUNT(*) AS n FROM taches WHERE supprimee = 0").get().n;
  assert.equal(nbTachesApres, nbTachesAvant, "les courses ne créent jamais de tâche de 30 min");
});

test("Autonomie : GET/PUT /api/autonomie supporte niveaux 0|1|2 et refuse les valeurs hors bornes", async () => {
  const g = await api("GET", "/api/autonomie");
  assert.equal(g.status, 200);
  assert.ok(g.body.regles.length >= 4);

  const p = await api("PUT", "/api/autonomie", {
    regles: { courses: 2, replanif_mineure: 1, echeance_ferme: 0 },
  });
  assert.equal(p.status, 200);
  assert.equal(p.body.parFamille.courses, 2);
  assert.equal(p.body.parFamille.replanif_mineure, 1);
  assert.equal(p.body.parFamille.echeance_ferme, 0);

  const invalide = await api("PUT", "/api/autonomie", {
    regles: [{ famille: "courses", niveau: 9 }],
  });
  assert.equal(invalide.status, 400);
});

test("Capture & Chat intelligents : reclassement courses/incubateur et outils taches_proposer, plan_simuler, plan_soulager", async () => {
  // 1. Garde-fou déterministe sur la capture
  const rCourses = reclasserCaptureDeterministe({ nature: "tache", titre: "Acheter tomates, lait, œufs", dureeMin: 30 });
  assert.equal(rCourses.nature, "liste");
  assert.equal(rCourses.liste, "Courses");
  assert.deepEqual(rCourses.articles, ["tomates", "lait", "œufs"]);
  assert.equal(rCourses.dureeMin, null);

  const rIdee = reclasserCaptureDeterministe({ nature: "tache", titre: "Et si je lançais un label indé ?" });
  assert.equal(rIdee.nature, "incubateur");

  // 2. Outils exposés au modèle en mode remy
  const nomsOutils = _outilsClient(true, { motionActif: true, lectureMotion: true }).map((t) => t.name);
  for (const attendu of [
    "taches_proposer",
    "taches_lister",
    "agenda_proposer",
    "plan_simuler",
    "plan_soulager",
    "liste_ajouter",
    "rappel_creer",
    "incubateur_ajouter",
  ]) {
    assert.ok(nomsOutils.includes(attendu), `outil manquant en mode remy : ${attendu}`);
  }

  // 3. Si le modèle appelle taches_proposer avec une liste de courses, le serveur redirige vers carnet/liste !
  const vues = [];
  const redir = await _executerOutil(
    "taches_proposer",
    {
      resume: "Ajouter les courses",
      actions: [{ type: "creer", nom: "Acheter tomates, lait, œufs", duree: "30" }],
    },
    (info) => vues.push(info),
    {},
  );
  assert.equal(redir.statut, "proposition_affichee");
  assert.equal(redir.redirige_vers, "liste_ajouter");
  assert.equal(vues[0].type, "carnet");
  assert.deepEqual(vues[0].actions[0].articles, ["tomates", "lait", "œufs"]);

  // 4. Vraie tâche dans taches_proposer avec horaire, echeance_type, pas_avant et recurrence
  const vuesTache = [];
  const propTache = await _executerOutil(
    "taches_proposer",
    {
      resume: "Planifier routine studio",
      actions: [
        {
          type: "creer",
          nom: "Enregistrer voix témoin",
          duree: "60",
          priorite: "HIGH",
          horaire: "musique",
          echeance_type: "souple",
          pas_avant: "2026-12-05",
          recurrence: "FREQ=WEEKLY;BYDAY=SA",
        },
      ],
    },
    (info) => vuesTache.push(info),
    {},
  );
  assert.equal(propTache.statut, "proposition_affichee");
  assert.equal(vuesTache[0].type, "motion");
  assert.equal(vuesTache[0].actions[0].horaire, "musique");
  assert.equal(vuesTache[0].actions[0].recurrence, "FREQ=WEEKLY;BYDAY=SA");

  // 5. Outils lecture seule plan_simuler et plan_soulager
  const resSim = await _executerOutil(
    "plan_simuler",
    { action: "ajouter-tache", tache: { titre: "Préparer maquette", dureeMin: 45, priorite: "MEDIUM" } },
    () => {},
    {},
  );
  assert.equal(resSim.ok, true);
  assert.equal(typeof resSim.avantApres?.resume, "string");

  const resSoul = await _executerOutil("plan_soulager", {}, () => {}, {});
  assert.equal(typeof resSoul.surcharge, "boolean");
  assert.ok(Array.isArray(resSoul.scenarios));
});
