// Tests complets du stockage natif des tâches Rémy (`taches-remy-v1`),
// des projets, de l'annulation universelle (`undo`), du cache `/api/plan`
// et de l'enrichissement `/api/dashboard` / `/api/semaine` / `/api/rituel`.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

console.log = () => {};
console.warn = () => {};

const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "remy-taches-test-"));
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

test("capacités déclarées dans /api/version", async () => {
  const r = await api("GET", "/api/version");
  assert.equal(r.status, 200);
  for (const cap of [
    "taches-remy-v1",
    "plan-gestes-v1",
    "agenda-remy-v1",
    "recurrences-v1",
    "plan-studio-v1",
    "incubateur-v1",
    "focus-domino-v1",
    "listes-v1",
  ]) {
    assert.ok(r.body.capacites.includes(cap), `capacité manquante : ${cap}`);
  }
});

test("bascule réglages vers sourceTaches=remy sans MOTION_API_KEY : CRUD, garde-fous et undo complet", async () => {
  const reg = await api("PUT", "/api/reglages", { sourceTaches: "remy", sourceAgenda: "remy" });
  assert.equal(reg.status, 200);
  assert.equal(reg.body.sourceTaches, "remy");
  assert.equal(reg.body.sourceAgenda, "remy");

  // 1. Créer un projet via /api/dossiers/:id { motion: true } (crée un projet natif Rémy)
  const proj = await api("PUT", "/api/dossiers/saas-atelier", { nom: "SaaS Atelier", motion: true });
  assert.equal(proj.status, 200);
  assert.ok(proj.body.projetMotion, "identifiant projet natif créé");

  // 2. Créer 3 tâches variées (ferme, souple avec horaire nommé, rappel REMINDER)
  const demain18h = new Date(Date.now() + 30 * 3600_000).toISOString();
  const apresDemain = new Date(Date.now() + 54 * 3600_000).toISOString();
  const c1 = await api("POST", "/api/motion/apply", {
    idCommande: "cmd-taches-1",
    resume: "Création lot initial Sam",
    actions: [
      {
        type: "creer",
        nom: "Livrer le devis Hugo",
        duree: "60",
        priorite: "ASAP",
        echeance: demain18h,
        echeance_type: "ferme",
        projet: "SaaS Atelier",
        horaire: "travail",
      },
      {
        type: "creer",
        nom: "Maquetter le refrain EP Studio",
        duree: "90",
        priorite: "HIGH",
        echeance: apresDemain,
        echeance_type: "souple",
        horaire: "musique",
      },
      {
        type: "creer",
        nom: "Envoyer RIB comptable",
        duree: "REMINDER",
        priorite: "MEDIUM",
      },
    ],
  });
  assert.equal(c1.status, 200, JSON.stringify(c1.body));
  assert.equal(c1.body.ok, true);
  assert.equal(c1.body.results.length, 3);
  const idDevis = c1.body.results[0].taskId;
  const idMusique = c1.body.results[1].taskId;
  assert.ok(idDevis.startsWith("remy-"));

  // Anti-doublon : recréer le même titre ouvert renvoie dejaLa sans dupliquer
  const doublon = await api("POST", "/api/motion/apply", {
    actions: [{ type: "creer", nom: "Livrer le devis Hugo", duree: "60" }],
  });
  assert.equal(doublon.status, 200);
  assert.equal(doublon.body.etat, "deja_la");
  assert.equal(doublon.body.results[0].dejaLa, true);

  // Garde-fou de nom : modifier avec un mauvais nom échoue proprement sans toucher la tâche
  const mauvaisNom = await api("POST", "/api/motion/apply", {
    actions: [{ type: "modifier", id: idDevis, nom: "Autre tâche", priorite: "LOW" }],
  });
  assert.equal(mauvaisNom.status, 200);
  assert.equal(mauvaisNom.body.ok, false);
  assert.match(mauvaisNom.body.results[0].erreur, /refusée par sécurité|s'appelle/);

  // 3. Modifier la tâche puis annuler la modification → restaure l'état exact d'avant
  const mod = await api("POST", "/api/motion/apply", {
    actions: [
      {
        type: "modifier",
        id: idMusique,
        nom: "Maquetter le refrain EP Studio",
        duree: "45",
        priorite: "LOW",
      },
    ],
  });
  assert.equal(mod.status, 200);
  assert.equal(mod.body.ok, true);

  const undoMod = await api("POST", "/api/motion/undo", { id: mod.body.ledgerId });
  assert.equal(undoMod.status, 200);
  assert.equal(undoMod.body.ok, true);
  const ligneRestauree = db().prepare("SELECT duree_min, priorite FROM taches WHERE id = ?").get(idMusique);
  assert.equal(ligneRestauree.duree_min, 90);
  assert.equal(ligneRestauree.priorite, "HIGH");

  // 4. Conflit à l'annulation : si la tâche a été retouchée entre-temps, undo refuse d'écraser
  const mod2 = await api("POST", "/api/motion/apply", {
    actions: [{ type: "modifier", id: idMusique, nom: "Maquetter le refrain EP Studio", duree: "60" }],
  });
  appliquerActions([{ type: "modifier", id: idMusique, nom: "Maquetter le refrain EP Studio", priorite: "ASAP" }]);
  const undoConflit = await api("POST", "/api/motion/undo", { id: mod2.body.ledgerId });
  assert.equal(undoConflit.status, 200);
  assert.equal(undoConflit.body.ok, false);
  assert.equal(undoConflit.body.undone[0].conflit, true);
  // Remettre à 90 min
  appliquerActions([{ type: "modifier", id: idMusique, nom: "Maquetter le refrain EP Studio", duree: "90", priorite: "HIGH" }]);

  // 5. Terminer puis annuler la clôture → rouvre la tâche
  const fin = await api("POST", "/api/motion/apply", {
    actions: [{ type: "terminer", id: idDevis, nom: "Livrer le devis Hugo" }],
  });
  assert.equal(fin.status, 200);
  assert.equal(fin.body.ok, true);
  assert.equal(db().prepare("SELECT etat FROM taches WHERE id = ?").get(idDevis).etat, "faite");

  const undoFin = await api("POST", "/api/motion/undo", { id: fin.body.ledgerId });
  assert.equal(undoFin.status, 200);
  assert.equal(undoFin.body.ok, true);
  assert.equal(db().prepare("SELECT etat FROM taches WHERE id = ?").get(idDevis).etat, "a_faire");
});

test("cache /api/plan stable (même calculeA sans changement) + /api/dashboard enrichi + alerteDispersion", async () => {
  // Deux GET /api/plan consécutifs sans changement rendent le même calculeA
  const p1 = await api("GET", "/api/plan");
  assert.equal(p1.status, 200);
  assert.ok(Array.isArray(p1.body.placements));
  assert.ok(Array.isArray(p1.body.nonPlacees));
  assert.ok(Array.isArray(p1.body.horairesNommes));
  assert.ok(p1.body.placements.length >= 2);

  const p2 = await api("GET", "/api/plan");
  assert.equal(p2.status, 200);
  assert.equal(p2.body.calculeA, p1.body.calculeA, "aucun recalcul inutile si l'empreinte est identique");

  // POST /api/plan/recalculer force un nouveau calcul
  await new Promise((r) => setTimeout(r, 5));
  const p3 = await api("POST", "/api/plan/recalculer", { declencheur: "test manuel" });
  assert.equal(p3.status, 200);
  assert.ok(p3.body.calculeA >= p1.body.calculeA);
  assert.equal(p3.body.declencheur, "test manuel");

  // Ajouter 3 autres projets actifs pour dépasser 3 projets en parallèle → alerteDispersion = true
  for (const nomProj of ["EP Studio", "Boutique de bougies", " Conseil Léa", "Refonte Site"]) {
    await api("POST", "/api/motion/apply", {
      actions: [
        {
          type: "creer",
          nom: `Avancer sur ${nomProj.trim()}`,
          duree: "30",
          priorite: "MEDIUM",
          projet: nomProj.trim(),
        },
      ],
    });
  }

  const dash = await api("GET", "/api/dashboard");
  assert.equal(dash.status, 200);
  assert.equal(dash.body.systeme.motion, true);
  assert.equal(dash.body.systeme.agenda, true);
  assert.equal(dash.body.systeme.taches, "remy");
  assert.equal(dash.body.systeme.agendaSource, "remy");
  assert.equal(typeof dash.body.systeme.relireGoogle, "boolean");
  assert.ok(dash.body.systeme.projetsActifsCount >= 4);
  assert.equal(dash.body.systeme.alerteDispersion, true);

  // Vérifier que les tâches placées portent bien tous les champs du contrat Studio
  const sem = await api("GET", "/api/semaine?jours=7");
  assert.equal(sem.status, 200);
  const tachesPlacees = sem.body.jours.flatMap((j) => j.items).filter((i) => i.type === "tache");
  assert.ok(tachesPlacees.length >= 2);
  for (const t of tachesPlacees) {
    assert.ok(["tient", "juste", "casse"].includes(t.etatPlan), `etatPlan invalide : ${t.etatPlan}`);
    assert.ok(Array.isArray(t.chunks) && t.chunks.length >= 1, "chunks présent");
    assert.ok(t.pourquoi && typeof t.pourquoi.texte === "string" && typeof t.pourquoi.code === "string", "pourquoi structuré");
  }

  // Vérifier /api/projets et /api/rituel en mode remy
  const projs = await api("GET", "/api/projets");
  assert.equal(projs.status, 200);
  assert.equal(projs.body.motion, true);
  assert.ok(projs.body.projets.length >= 4);

  const rit = await api("GET", "/api/rituel");
  assert.equal(rit.status, 200);
  assert.equal(rit.body.sources.motion, "ok");
});
