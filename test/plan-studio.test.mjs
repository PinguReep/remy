// Tests du Studio de planification (`plan-studio-v1`, `plan-gestes-v1`) :
//   - calcul hors boucle principale en `worker_thread` avec annulation des requêtes obsolètes ;
//   - horaires nommés (`GET/PUT /api/horaires`) et placement dans la bonne catégorie de vie ;
//   - épinglage R0, « Pas maintenant », type d'échéance (`PUT /api/taches/:id/place`) + undo ;
//   - simulation Avant / Après zéro écriture (`POST /api/plan/simuler`) ;
//   - « Comment faire passer ça plus tôt ? » (`GET /api/taches/:id/passer-plus-tot`) ;
//   - « Soulager ma semaine » scénarios A/B/C + vieilles tâches > 6 j (`GET/POST /api/plan/soulager`).

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

console.log = () => {};
console.warn = () => {};

const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "remy-plan-studio-"));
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
const { arreterPlanWorker, appelerWorker } = await import("../lib/plan.js");
const { appliquerActions } = await import("../lib/taches.js");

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

test("worker_thread dédié : ne bloque pas la boucle HTTP et annule les requêtes intermédiaires obsolètes", async () => {
  // Lancer 6 appels avec la même clé de remplacement pendant que le 1er tourne dans le worker :
  // les requêtes intermédiaires en attente sont remplacées et seule la dernière aboutit.
  const entreeLourde = {
    maintenant: Date.parse("2026-11-02T08:00:00Z"),
    tz: "Europe/Paris",
    taches: Array.from({ length: 18 }, (_, i) => ({
      id: `w-${i}`,
      titre: `Tâche lourde ${i}`,
      duree: 45,
      priorite: i % 3 === 0 ? "HIGH" : "MEDIUM",
      echeance: Date.parse("2026-11-06T17:00:00Z"),
      echeanceType: "souple",
    })),
  };

  let ticksBouclePrincipale = 0;
  const timer = setInterval(() => {
    ticksBouclePrincipale++;
  }, 2);

  const promesses = [];
  // Le premier occupe immédiatement le worker
  promesses.push(appelerWorker("planifier", { entree: entreeLourde }));
  // Les 5 suivants partagent la même clé client : les 4 premiers dans la file doivent être annulés (REMPLACEE)
  for (let k = 1; k <= 5; k++) {
    promesses.push(
      appelerWorker("planifier", { entree: entreeLourde }, { cleRemplacement: "glisser-studio" }).then(
        (v) => ({ statut: "ok", k, n: v.placements.length }),
        (err) => ({ statut: err.code, k }),
      ),
    );
  }

  const res = await Promise.all(promesses);
  clearInterval(timer);

  assert.ok(ticksBouclePrincipale >= 1, "la boucle principale Node a continué de tourner librement pendant le calcul worker");
  const remplacees = res.slice(1).filter((x) => x.statut === "REMPLACEE");
  const reussies = res.slice(1).filter((x) => x.statut === "ok");
  assert.equal(remplacees.length, 4, "les 4 simulations intermédiaires obsolètes ont été annulées avant exécution");
  assert.equal(reussies.length, 1);
  assert.equal(reussies[0].k, 5, "la dernière requête a bien été exécutée");
});

test("GET/PUT /api/horaires : 5 horaires nommés par défaut et respect strict de l'horaire Musique", async () => {
  const hGet = await api("GET", "/api/horaires");
  assert.equal(hGet.status, 200);
  assert.equal(hGet.body.horaires.length, 5);
  const ids = hGet.body.horaires.map((h) => h.id);
  for (const attendu of ["travail", "terrain", "musique", "perso", "bonheur"]) {
    assert.ok(ids.includes(attendu), `horaire manquant : ${attendu}`);
  }

  // Restreindre l'horaire musique uniquement au samedi 14:00-18:00
  const hPut = await api("PUT", "/api/horaires", {
    horaires: [
      {
        id: "musique",
        nom: "Musique & Studio",
        couleur: "#8B5CF6",
        icone: "music",
        categorieVie: "musique",
        plages: {
          lundi: [],
          mardi: [],
          mercredi: [],
          jeudi: [],
          vendredi: [],
          samedi: [{ debut: "14:00", fin: "18:00" }],
          dimanche: [],
        },
      },
    ],
  });
  assert.equal(hPut.status, 200);

  const c = await api("POST", "/api/motion/apply", {
    actions: [{ type: "creer", nom: "Mixer morceau Hugo", duree: "60", priorite: "HIGH", horaire: "musique" }],
  });
  const idMix = c.body.results[0].taskId;

  const plan = await api("GET", "/api/plan");
  const pMix = plan.body.placements.find((p) => p.id === idMix);
  assert.ok(pMix, "la tâche musique est placée");
  const jourSemaineParis = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", weekday: "long" }).format(
    new Date(pMix.debut),
  );
  assert.equal(jourSemaineParis.toLowerCase(), "samedi", "placée exclusivement le samedi dans la plage Musique & Studio");
});

test("PUT /api/taches/:id/place : épinglage R0, conflit RDV non déplacé en silence, pasMaintenant et undo", async () => {
  // Créer deux tâches de travail
  const creation = await api("POST", "/api/motion/apply", {
    actions: [
      { type: "creer", nom: "Architecture API SaaS", duree: "60", priorite: "HIGH", horaire: "travail" },
      { type: "creer", nom: "Revue contrat Léa", duree: "60", priorite: "MEDIUM", horaire: "travail" },
    ],
  });
  const [idArchi, idContrat] = creation.body.results.map((r) => r.taskId);

  const planInitial = await api("GET", "/api/plan");
  const pArchiAvant = planInitial.body.placements.find((p) => p.id === idArchi);
  assert.ok(pArchiAvant);

  // Épingler Architecture API 2 heures plus tard
  const debutEpingle = pArchiAvant.debut + 2 * 3600_000;
  const finEpingle = debutEpingle + 3600_000;
  const ep = await api("PUT", `/api/taches/${idArchi}/place`, {
    epingle: { debut: debutEpingle, fin: finEpingle },
  });
  assert.equal(ep.status, 200);
  assert.ok(ep.body.ledgerId);
  const pEpinglee = ep.body.plan.placements.find((p) => p.id === idArchi);
  assert.equal(pEpinglee.debut, debutEpingle);
  assert.equal(pEpinglee.pourquoi.code, "epinglee");
  assert.match(pEpinglee.pourquoi.texte, /Tu l'as placée ici/);

  // Ajouter un RDV fixe sur le même créneau : la tâche épinglée (R0) NE bouge PAS en silence !
  await api("POST", "/api/google/apply", {
    actions: [
      {
        type: "creer",
        titre: "Appel surprise fournisseur",
        debut: new Date(debutEpingle).toISOString(),
        fin: new Date(finEpingle).toISOString(),
      },
    ],
  });
  const planAvecRdv = await api("GET", "/api/plan?frais=1");
  const pToujoursLa = planAvecRdv.body.placements.find((p) => p.id === idArchi);
  assert.equal(pToujoursLa.debut, debutEpingle, "une tâche épinglée par Sam n'est jamais déplacée en silence par un RDV");

  // Annuler l'épinglage via /api/motion/undo
  const undoEp = await api("POST", "/api/motion/undo", { id: ep.body.ledgerId });
  assert.equal(undoEp.status, 200);
  assert.equal(undoEp.body.ok, true);
  const ligneArchi = db().prepare("SELECT epingle_debut FROM taches WHERE id = ?").get(idArchi);
  assert.equal(ligneArchi.epingle_debut, null);

  // Format client iOS : { epingle: true, debut: ISO, fin: ISO } déplace et épingle sur le créneau demandé
  const debutIos = debutEpingle + 3600_000;
  const finIos = debutIos + 3600_000;
  const epIos = await api("PUT", `/api/taches/${idArchi}/place`, {
    epingle: true,
    debut: new Date(debutIos).toISOString(),
    fin: new Date(finIos).toISOString(),
  });
  assert.equal(epIos.status, 200);
  assert.equal(epIos.body.plan.placements.find((p) => p.id === idArchi).debut, debutIos);
  await api("POST", "/api/motion/undo", { id: epIos.body.ledgerId });

  // « Pas maintenant » sur Revue contrat Léa → repousse son créneau et s'annule aussi
  const planAvantPm = await api("GET", "/api/plan");
  const pContratAvant = planAvantPm.body.placements.find((p) => p.id === idContrat);
  const pm = await api("PUT", `/api/taches/${idContrat}/place`, { pasMaintenant: true });
  assert.equal(pm.status, 200);
  const pContratApres = pm.body.plan.placements.find((p) => p.id === idContrat);
  assert.ok(pContratApres.debut > pContratAvant.debut, "Pas maintenant repousse effectivement la tâche");

  const undoPm = await api("POST", "/api/motion/undo", { id: pm.body.ledgerId });
  assert.equal(undoPm.status, 200);
  assert.equal(db().prepare("SELECT libre_a FROM taches WHERE id = ?").get(idContrat).libre_a, null);
});

test("POST /api/plan/simuler : aperçu Avant / Après fidèle et zéro écriture en base", async () => {
  const nbPlansAvant = db().prepare("SELECT COUNT(*) AS n FROM plans").get().n;
  const nbTachesAvant = db().prepare("SELECT COUNT(*) AS n FROM taches WHERE supprimee = 0").get().n;

  // Simuler l'ajout d'une tâche impossible (8 h en échéance ferme dans 30 min)
  const simImpossible = await api("POST", "/api/plan/simuler", {
    action: "ajouter-tache",
    tache: {
      titre: "Refonte complète urgente",
      dureeMin: 480,
      priorite: "ASAP",
      echeance: new Date(Date.now() + 30 * 60_000).toISOString(),
      echeanceType: "ferme",
      horaire: "travail",
    },
  });
  assert.equal(simImpossible.status, 200);
  assert.equal(simImpossible.body.ok, true);
  assert.equal(simImpossible.body.avantApres.tientEcheancesFermes, false);
  assert.equal(typeof simImpossible.body.avantApres.resume, "string");

  // Vérifier zéro écriture en base !
  const nbTachesApres = db().prepare("SELECT COUNT(*) AS n FROM taches WHERE supprimee = 0").get().n;
  const nbPlansApres = db().prepare("SELECT COUNT(*) AS n FROM plans").get().n;
  assert.equal(nbTachesApres, nbTachesAvant, "aucune tâche écrite par /api/plan/simuler");
  assert.equal(nbPlansApres, nbPlansAvant, "aucun plan enregistré par /api/plan/simuler");
});

test("GET /api/taches/:id/passer-plus-tot : propose des leviers actionnables (lever pas_avant, priorité…)", async () => {
  // Choisir un jour ouvré dans 7 jours pour que pas_avant retienne réellement la tâche
  const dans7Jours = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const dans2JoursIso = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const c = await api("POST", "/api/motion/apply", {
    actions: [
      {
        type: "creer",
        nom: "Préparer dossier subvention",
        duree: "60",
        priorite: "LOW",
        pas_avant: dans7Jours,
        horaire: "travail",
      },
    ],
  });
  const idSub = c.body.results[0].taskId;
  await api("POST", "/api/plan/recalculer", {});

  const r = await api("GET", `/api/taches/${idSub}/passer-plus-tot?finAvant=${encodeURIComponent(dans2JoursIso)}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.id, idSub);
  assert.ok(Array.isArray(r.body.pistes) && r.body.pistes.length >= 1, "au moins une piste proposée");
  assert.ok(
    r.body.pistes.some((p) => p.gainMin > 0 && p.actionProposee),
    "propose au moins une piste concrète avec gain en minutes et action prête à exécuter",
  );
});

test("GET/POST /api/plan/soulager : détecte la surcharge + vieilles tâches > 6 j, scénarios A/B/C et undo", async () => {
  // Créer une vieille tâche en retard de 9 jours
  const ilYA9Jours = new Date(Date.now() - 9 * 86_400_000).toISOString();
  appliquerActions([
    {
      type: "creer",
      id: "remy-vieille-9j",
      nom: "Trier les vieilles factures papier",
      duree: 45,
      priorite: "LOW",
      echeance: ilYA9Jours,
      echeance_type: "souple",
    },
  ]);

  // Injecter une grosse surcharge d'échéances sur les 24 prochaines heures (~16 h de travail)
  const demainSoir = new Date(Date.now() + 22 * 3600_000).toISOString();
  const actionsSurcharge = Array.from({ length: 8 }, (_, i) => ({
    type: "creer",
    nom: `Module critique surcharge #${i + 1}`,
    duree: "120",
    priorite: i < 4 ? "ASAP" : "HIGH",
    echeance: demainSoir,
    echeance_type: i < 2 ? "ferme" : "souple",
    horaire: "travail",
  }));
  await api("POST", "/api/motion/apply", { actions: actionsSurcharge });

  const s = await api("GET", "/api/plan/soulager");
  assert.equal(s.status, 200);
  assert.equal(s.body.surcharge, true);
  assert.ok(s.body.manqueMin > 0);
  assert.ok(s.body.scenarios.length >= 1);
  assert.equal(s.body.scenarios[0].etiquette, "A");
  assert.ok(s.body.vieillesTaches.some((v) => v.id === "remy-vieille-9j" && v.retardJours >= 8));

  // Appliquer le scénario A puis vérifier qu'il est annulable
  const app = await api("POST", "/api/plan/soulager/appliquer", { scenarioId: s.body.scenarios[0].id });
  assert.equal(app.status, 200);
  assert.equal(app.body.ok, true);
  assert.ok(app.body.ledgerId);

  const undo = await api("POST", "/api/motion/undo", { id: app.body.ledgerId });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.ok, true);
});
