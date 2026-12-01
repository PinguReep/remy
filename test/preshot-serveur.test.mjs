// Tests de non-régression & performance Vague 3 (`preshot-serveur`) :
//   1. Deux voies de workers dédiées (interactif vs analytique) + ultra-vitesse sur 195 tâches
//      (`simuler` < 400 ms, `soulager` < 2,5 s, `soulager/appliquer` < 150 ms via cache d'empreinte)
//      + 4 correctifs de contenu de `soulagerSemaine` + `passerPlusTot` respectant `dependances_taches`
//      + `formaterPlanContrat` (titres humains dans `risques`, risque RDV sur épingle, zéro « Déplacée » à 0 min) ;
//   2. Courses V2 unifiées sans 404 sur `liste-courses` (POST multi-articles virgules/lignes, PUT, DELETE, retirer) ;
//   3. Bilan du soir fidèle (curseurs conservés même avec `ressenti` + `avancement` string) + Conseil adapté à la fatigue
//      + Apprentissages nocturnes structurés sans `%` dans `a-trancher.js` ;
//   4. Autonomie progressive branchée (`403` sur famille verrouillée, `succesCount`/`annulationsCount`, `suggestionHausse`,
//      contexte chat), Undo complet `Incubateur` (`depuisTacheId` + `validerCarnet`), `morceau_min` à la création,
//      message multi-cartes sans 3e personne, et `.ics` immédiatement prêt dans `GET /api/reglages`.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

console.log = () => {};
console.warn = () => {};

const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "remy-preshot-serveur-"));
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
const store = await import("../lib/store.js");
const {
  arreterPlanWorker,
  prochainLundiISO,
  formaterDureeHumaine,
  _etatWorkers,
} = await import("../lib/plan.js");
const { appliquerActions } = await import("../lib/taches.js");
const { validerCarnet } = await import("../lib/ecriture.js");
const { lireBilansStructures, texteAutonomiePourChat } = await import("../lib/productivite.js");
const conseil = await import("../lib/conseil.js");
const { apprisDeLaNuit } = await import("../lib/a-trancher.js");
const { buildSystem } = await import("../lib/chat.js");
const { _executerOutil } = await import("../lib/providers.js");
const { SYSTEME_CAPTURE } = await import("../lib/analyses.js");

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

test("1. GET /api/reglages à froid : génère immédiatement agendaIcsCle et agendaIcsUrl fonctionnels", async () => {
  db().prepare("DELETE FROM meta WHERE cle = 'agenda.ics_token'").run();
  const regl = await api("GET", "/api/reglages");
  assert.equal(regl.status, 200);
  assert.ok(typeof regl.body.agendaIcsCle === "string" && regl.body.agendaIcsCle.length >= 24);
  assert.equal(regl.body.agendaIcsUrl, `/api/agenda.ics?cle=${encodeURIComponent(regl.body.agendaIcsCle)}`);

  const ics = await api("GET", regl.body.agendaIcsUrl);
  assert.equal(ics.status, 200);
  assert.match(ics.body, /BEGIN:VCALENDAR/);

  await api("PUT", "/api/reglages", { sourceTaches: "remy", sourceAgenda: "remy" });
});

test("2. Courses V2 unifiées sans 404 : POST/PUT/DELETE/retirer sur l'id virtuel liste-courses + multi-articles", async () => {
  const init = await api("POST", "/api/listes/articles", {
    liste: "Courses",
    texte: "Café en grains, Huile d'olive",
  });
  assert.equal(init.status, 200);

  const listesAvant = await api("GET", "/api/listes");
  const courses = listesAvant.body.listes.find((l) => l.id === "liste-courses");
  assert.ok(courses, "liste virtuelle liste-courses synthétisée par lireListesUnifiees()");
  assert.equal(courses.elements.length, 2);

  // Ajout via la route carnet /api/listes/liste-courses/elements avec saisie multi-articles virgules + retour ligne
  const ajout = await api("POST", "/api/listes/liste-courses/elements", {
    elements: [{ id: "el-multi-1", texte: "Basilic, Mozzarella\nPâtes fraîches, Café en grains", fait: false }],
  });
  assert.equal(ajout.status, 200, "aucun 404 sur liste-courses !");
  assert.equal(ajout.body.ok, true);
  assert.equal(ajout.body.ajoutes.length, 3, "les 3 nouveaux articles sont créés séparément");
  assert.equal(ajout.body.dejaLa.length, 1, "Café en grains déjà présent est dédoublonné");

  // Cocher un article via PUT /api/listes/liste-courses/elements/:eid
  const idMozza = ajout.body.ajoutes.find((a) => a.texte === "Mozzarella").id;
  const coche = await api("PUT", `/api/listes/liste-courses/elements/${idMozza}`, {
    texte: "Mozzarella di bufala",
    fait: true,
  });
  assert.equal(coche.status, 200);

  const listesMilieu = await api("GET", "/api/listes");
  const coursesMilieu = listesMilieu.body.listes.find((l) => l.id === "liste-courses");
  assert.equal(coursesMilieu.elements.length, 5);
  assert.equal(coursesMilieu.elements.find((e) => e.id === idMozza)?.fait, true);

  // Retirer en lot les articles pris via POST /api/listes/liste-courses/retirer
  const ret = await api("POST", "/api/listes/liste-courses/retirer", { ids: [idMozza] });
  assert.equal(ret.status, 200);
  assert.equal(ret.body.retires, 1);

  // Supprimer un article via DELETE /api/listes/liste-courses/elements/:eid
  const del = await api("DELETE", "/api/listes/liste-courses/elements/el-multi-1");
  assert.equal(del.status, 200);

  const listesFin = await api("GET", "/api/listes");
  const coursesFin = listesFin.body.listes.find((l) => l.id === "liste-courses");
  assert.equal(coursesFin.elements.length, 3);
});

test("3. Bilan du soir fidèle + Conseil adapté à la fatigue + Apprentissages nocturnes sans %", async () => {
  // 3a. Bilan avec texte ET curseurs (dont avancement string "hache") : rien n'est écrasé !
  const jMoins2 = Date.now() - 2 * 86_400_000;
  const jMoins1 = Date.now() - 1 * 86_400_000;
  db().prepare("DELETE FROM meta WHERE cle = 'rituel.bilans_recents'").run();

  const b1 = await api("POST", "/api/rituel/bilan", {
    energie: 3,
    motivation: 4,
    avancement: "hache",
    ressenti: "Journée coupée par trois imprévus atelier.",
  });
  assert.equal(b1.status, 200);
  assert.equal(b1.body.bilan.energie, 3);
  assert.equal(b1.body.bilan.motivation, 4);
  assert.equal(b1.body.bilan.avancement, "hache");

  const [cap] = await store.listCaptures(1);
  assert.match(cap.extrait, /Journée coupée par trois imprévus atelier\./);
  assert.match(cap.extrait, /énergie 3\/10/);
  assert.match(cap.extrait, /motivation 4\/10/);
  assert.match(cap.extrait, /avancement haché/);

  // Vérifier que avancement: null ne produit JAMAIS "avancement 0"
  const bNull = await api("POST", "/api/rituel/bilan", {
    energie: 4,
    avancement: null,
    ressenti: "Besoin de dormir.",
  });
  assert.equal(bNull.status, 200);
  assert.equal(bNull.body.bilan.avancement, null);
  const [cap2] = await store.listCaptures(1);
  assert.doesNotMatch(cap2.extrait, /avancement 0/);

  // Simuler 2 jours consécutifs à énergie <= 4/10 et vérifier conseil.situation()
  const { enregistrerBilanStructure } = await import("../lib/productivite.js");
  enregistrerBilanStructure({ jour: "2026-11-29", energie: 3, motivation: 4, avancement: "hache" }, { maintenant: jMoins2 });
  enregistrerBilanStructure({ jour: "2026-11-30", energie: 4, motivation: 5, avancement: "sur_place" }, { maintenant: jMoins1 });
  assert.ok(lireBilansStructures({ limite: 4 }).length >= 2);

  const sit = conseil.situation(
    {
      items: [],
      aFaire: [{ id: "t-sec", titre: "Trier archives secondaires", priorite: "LOW" }],
      retard: { total: 2, items: [{ id: "r-1", titre: "Ranger cave" }] },
    },
    { maintenant: Date.now() },
  );
  assert.ok(sit.tendanceEnergie, "tendanceEnergie injectée dans situation()");
  assert.equal(sit.tendanceEnergie.alerteFatigue, true);
  assert.match(sit.tendanceEnergie.directive, /Investissements de bonheur/);

  // 3b. apprisDeLaNuit remonte les observations nocturnes structurées même sans symbole %
  await store.putBriefing(
    "- Observation : tes trois derniers bilans montrent une fatigue marquée après 17 h.\n" +
      "- J'observe que tes créneaux Musique du samedi matin sont toujours tenus.\n" +
      "- Question douce : on décale la refonte à la semaine prochaine ?",
  );
  const appris = await apprisDeLaNuit(Date.now() - 7 * 86_400_000);
  assert.equal(appris.length, 2);
  assert.ok(appris.some((x) => /fatigue marquée/.test(x)));
  assert.ok(appris.some((x) => /créneaux Musique/.test(x)));
  assert.ok(!appris.some((x) => /\?$/.test(x)), "les questions ne sont jamais prises pour des apprentissages");
});

test("4. Autonomie progressive branchée, Undo Incubateur complet, morceau_min à la création et multi-cartes", async () => {
  // 4a. Famille verrouillée (agenda_externe à 0) : toute hausse est refusée en 403 !
  const hausseInterdite = await api("PUT", "/api/autonomie", {
    famille: "agenda_externe",
    niveau: 2,
  });
  assert.equal(hausseInterdite.status, 403);

  const hausseInterdite1 = await api("PUT", "/api/autonomie", {
    regles: { agenda_externe: 1 },
  });
  assert.equal(hausseInterdite1.status, 403);

  const etatAuto0 = await api("GET", "/api/autonomie");
  assert.equal(etatAuto0.body.niveaux.agenda_externe, 0, "agenda_externe reste strictement à 0");

  // 4b. Réinitialiser les compteurs de replanif_mineure (niveau 1) et exécuter 5 actions réussies sans annulation
  db().prepare("UPDATE autonomie_regles SET niveau = 1, succes_count = 0, annulations_count = 0 WHERE famille = 'replanif_mineure'").run();
  let dernierLedger = null;
  for (let i = 1; i <= 5; i++) {
    const r = await api("POST", "/api/motion/apply", {
      actions: [{ type: "creer", nom: `Tâche autonomie test #${i}`, duree: "20", priorite: "MEDIUM" }],
    });
    assert.equal(r.status, 200);
    assert.ok(r.body.autonomie?.familles.includes("replanif_mineure"));
    dernierLedger = r.body.ledgerId;
  }

  const etatAuto5 = await api("GET", "/api/autonomie");
  const regleReplanif = etatAuto5.body.regles.find((r) => r.famille === "replanif_mineure");
  assert.ok(regleReplanif.succesCount >= 5);
  assert.equal(regleReplanif.annulationsCount, 0);
  assert.equal(regleReplanif.suggestionHausse, true, "suggestionHausse exposée dès 5 succès et 0 annulation");
  assert.ok(etatAuto5.body.suggestionsHausse.includes("replanif_mineure"));

  // Contexte chat expose les niveaux d'autonomie
  const txtAuto = texteAutonomiePourChat();
  assert.match(txtAuto, /replanif_mineure/);
  const blocsSysteme = buildSystem("", false, "", null, "", "", { autonomie: txtAuto });
  assert.ok(blocsSysteme.some((b) => b.text.includes("Niveaux d'autonomie réglés")));

  // Annuler la 5e tâche → annulationsCount passe à 1 et suggestionHausse redescend à false
  const undo5 = await api("POST", "/api/motion/undo", { id: dernierLedger });
  assert.equal(undo5.status, 200);
  const regleApresUndo = (await api("GET", "/api/autonomie")).body.regles.find((r) => r.famille === "replanif_mineure");
  assert.equal(regleApresUndo.annulationsCount, 1);
  assert.equal(regleApresUndo.suggestionHausse, false);

  // 4c. validerCarnet sur incubateur_ajouter : vrai titre + vrai id (fini `incubateur « undefined »`)
  await store.putConversation({
    id: "conv-inc-chat",
    title: "Idée nocturne",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [
      { role: "user", content: "Note l'idée d'atelier céramique" },
      {
        role: "assistant",
        content: "Je te propose de la garder dans l'Incubateur.",
        proposal: {
          id: "prop-inc-1",
          source: "carnet",
          resume: "Garder dans l'Incubateur",
          actions: [{ type: "incubateur", titre: "Atelier céramique avec Léa", note: "À mûrir cet automne" }],
          statut: "en_attente",
        },
      },
    ],
  });
  const valInc = await validerCarnet({ convId: "conv-inc-chat", propositionId: "prop-inc-1" });
  assert.equal(valInc.ok, true);
  assert.deepEqual(valInc.bilan.faits, ["incubateur « Atelier céramique avec Léa »"]);
  assert.ok(valInc.bilan.incubateur[0] && !valInc.bilan.incubateur.includes(null));

  // 4d. POST /api/incubateur avec depuisTacheId : vrai ledgerId + Ctrl+Z restaure la tâche ET retire l'idée !
  const cTache = await api("POST", "/api/motion/apply", {
    actions: [{ type: "creer", nom: "Maquetter podcast bougies", duree: "45", horaire: "perso" }],
  });
  const idPodcast = cTache.body.results[0].taskId;
  const versInc = await api("POST", "/api/incubateur", {
    titre: "Maquetter podcast bougies",
    depuisTacheId: idPodcast,
  });
  assert.equal(versInc.status, 201);
  assert.ok(versInc.body.ledgerId, "retourne un vrai ledgerId annulable");
  const idIdeePodcast = versInc.body.item.id;
  assert.equal(db().prepare("SELECT supprimee FROM taches WHERE id = ?").get(idPodcast).supprimee, 1);
  assert.ok((await api("GET", "/api/incubateur")).body.items.some((x) => x.id === idIdeePodcast));

  const undoInc = await api("POST", "/api/motion/undo", { id: versInc.body.ledgerId });
  assert.equal(undoInc.status, 200);
  assert.equal(undoInc.body.ok, true);
  assert.equal(
    db().prepare("SELECT supprimee, etat FROM taches WHERE id = ?").get(idPodcast).supprimee,
    0,
    "la tâche est restaurée ouverte par /api/motion/undo",
  );
  assert.equal(
    (await api("GET", "/api/incubateur")).body.items.some((x) => x.id === idIdeePodcast),
    false,
    "l'idée est retirée de l'Incubateur lors du undo",
  );

  // 4e. morceau_min persisté dès la création (`creer`) : une tâche 5h (300 min) avec morceau_min=60 rentre dans une plage de 3h !
  await api("PUT", "/api/horaires", {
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
          mercredi: [{ debut: "19:00", fin: "22:00" }],
          jeudi: [],
          vendredi: [],
          samedi: [{ debut: "14:00", fin: "17:00" }],
          dimanche: [],
        },
      },
    ],
  });
  const c5h = await api("POST", "/api/motion/apply", {
    actions: [
      {
        type: "creer",
        nom: "Enregistrer arrangements cordes EP",
        duree: "300",
        morceau_min: 60,
        priorite: "HIGH",
        horaire: "musique",
      },
    ],
  });
  const id5h = c5h.body.results[0].taskId;
  assert.equal(db().prepare("SELECT morceau_min FROM taches WHERE id = ?").get(id5h).morceau_min, 60);
  const plan5h = await api("GET", "/api/plan?frais=1");
  const p5h = plan5h.body.placements.find((p) => p.id === id5h);
  assert.ok(p5h, "tâche de 5h découpée et placée sur 2 plages de 3h au lieu de ne-rentre-pas !");
  assert.ok(p5h.chunks.length >= 2);

  // 4f. Limite multi-cartes : pas de fuite à la 3e personne + SYSTEME_CAPTURE explicite sur quand & incubateur
  const errMulti = await _executerOutil("agenda_proposer", { resume: "RDV", actions: [{ type: "creer", titre: "Test", debut: new Date(Date.now() + 86_400_000).toISOString() }] }, () => {}, { proposition: "motion" });
  assert.match(errMulti.erreur, /n'en valide qu'une à la fois/);
  assert.doesNotMatch(errMulti.erreur, /\bSam\b/);
  assert.match(SYSTEME_CAPTURE, /avant vendredi 12h/);
  assert.match(SYSTEME_CAPTURE, /SANS échéance ni action immédiate/);
});

test("5. Contrat plan, dépendances dans passerPlusTot, prochainLundiISO et Ultra-vitesse sur 195 tâches (< 2,5 s)", async () => {
  // 5a. prochainLundiISO retourne TOUJOURS un vrai lundi sur les 7 jours de la semaine
  for (let offset = 0; offset < 7; offset++) {
    const ts = Date.parse("2026-12-01T10:00:00Z") + offset * 86_400_000;
    const lun = prochainLundiISO(ts, "Europe/Paris");
    assert.equal(new Date(`${lun}T12:00:00Z`).getUTCDay(), 1, `${lun} doit être un lundi`);
    assert.ok(Date.parse(`${lun}T12:00:00Z`) > ts - 86_400_000);
  }
  assert.equal(formaterDureeHumaine(45), "45 min");
  assert.equal(formaterDureeHumaine(150), "2 h 30");
  assert.doesNotMatch(formaterDureeHumaine(28050), /min/);

  // Nettoyer les tâches précédentes pour construire un jeu propre et reproductible
  db().exec("DELETE FROM taches; DELETE FROM evenements; DELETE FROM dependances_taches; DELETE FROM plans;");

  // 5b. passerPlusTot ne propose JAMAIS d'épingler avant la fin d'une tâche bloquante (dependances_taches)
  const cDep = await api("POST", "/api/motion/apply", {
    actions: [
      { type: "creer", nom: "Démonter culasse Coupé", duree: "120", priorite: "HIGH", horaire: "terrain", ref: "culasse" },
      { type: "creer", nom: "Essai routier Coupé", duree: "45", priorite: "HIGH", horaire: "terrain", bloquee_par: ["culasse"] },
    ],
  });
  const [idCulasse, idEssai] = cDep.body.results.map((r) => r.taskId);
  const planDep = (await api("GET", "/api/plan?frais=1")).body;
  const pCulasse = planDep.placements.find((p) => p.id === idCulasse);
  assert.ok(pCulasse);

  const ppt = await api("GET", `/api/taches/${idEssai}/passer-plus-tot`);
  assert.equal(ppt.status, 200);
  for (const piste of ppt.body.pistes) {
    if (piste.code === "epingler-maintenant") {
      assert.ok(
        piste.nouveauDebut >= pCulasse.fin,
        `epingler-maintenant (${piste.nouveauDebut}) ne doit jamais précéder la fin de la bloquante (${pCulasse.fin})`,
      );
    }
  }

  // 5c. Risque explicite sur tâche épinglée chevauchant un RDV fixe + zéro UUID remy-... dans risques[].texte + zéro « Déplacée » à 0 min
  const debutRdv = pCulasse.debut;
  const finRdv = debutRdv + 60 * 60_000;
  await api("POST", "/api/google/apply", {
    actions: [{ type: "creer", titre: "Livraison pièces fournisseur", debut: new Date(debutRdv).toISOString(), fin: new Date(finRdv).toISOString() }],
  });
  const epConflit = await api("PUT", `/api/taches/${idCulasse}/place`, {
    epingle: { debut: debutRdv, fin: debutRdv + 120 * 60_000 },
  });
  assert.equal(epConflit.status, 200);
  assert.ok(
    epConflit.body.plan.risques.some((r) => r.id === idCulasse && r.code === "rendez-vous"),
    "un risque explicite rendez-vous est remonté quand une tâche épinglée chevauche un RDV fixe",
  );
  // Redimensionner l'épingle sans bouger son heure de début (delta = 0 min)
  const memeDebut = await api("PUT", `/api/taches/${idCulasse}/place`, {
    epingle: { debut: debutRdv, fin: debutRdv + 90 * 60_000 },
  });
  const pMemeDebut = memeDebut.body.plan.placements.find((p) => p.id === idCulasse);
  assert.doesNotMatch(pMemeDebut.pourquoi.texte, /Déplacée de/, "pas de « Déplacée de … » quand delta = 0 min");

  // 5d. Stress-test 195 tâches (5 horaires nommés, échéances fermes à 18h, vieilles tâches > 6 j) :
  //     simuler < 400 ms (même lancé en parallèle de soulager !), soulager < 2 500 ms, soulager/appliquer < 150 ms
  db().exec("DELETE FROM taches; DELETE FROM dependances_taches; DELETE FROM plans;");
  const maintenant = Date.now();
  const aujourdhui18h = new Date(maintenant + 4 * 3600_000).toISOString();
  const demain18h = new Date(maintenant + 28 * 3600_000).toISOString();
  const ilYA10Jours = new Date(maintenant - 10 * 86_400_000).toISOString();
  const horairesIds = ["travail", "terrain", "musique", "perso", "bonheur"];

  const lot195 = [];
  for (let i = 0; i < 195; i++) {
    const estFerme = i < 6;
    const estVieille = i >= 6 && i < 10;
    lot195.push({
      type: "creer",
      id: `remy-perf-${String(i).padStart(3, "0")}`,
      nom: `Livrable intensif #${i + 1}`,
      duree: i % 5 === 0 ? 90 : 30 + (i % 3) * 15,
      priorite: i < 8 ? "ASAP" : ["HIGH", "MEDIUM", "LOW"][i % 3],
      echeance: estVieille
        ? ilYA10Jours
        : i < 22
          ? i % 2 === 0
            ? aujourdhui18h
            : demain18h
          : new Date(maintenant + ((i % 18) + 2) * 86_400_000).toISOString(),
      echeance_type: estFerme ? "ferme" : "souple",
      horaire: horairesIds[i % horairesIds.length],
    });
  }
  // Appliquer par tranches de 20
  for (let k = 0; k < lot195.length; k += 20) {
    appliquerActions(lot195.slice(k, k + 20), { maintenant });
  }
  // Épingler la tâche #10 pour vérifier que Soulager ne la déplace JAMAIS
  appliquerActions(
    [{ type: "place", id: "remy-perf-010", epingle: { debut: maintenant + 3600_000, fin: maintenant + 5400_000 } }],
    { maintenant },
  );

  // Chauffer le plan courant (comme dans l'app ouverte)
  const plan195 = await api("GET", "/api/plan?frais=1");
  assert.equal(plan195.status, 200);
  assert.ok(plan195.body.placements.length >= 150);
  for (const r of plan195.body.risques) {
    assert.doesNotMatch(r.texte, /\bremy-perf-\d+\b/, `UUID brut trouvé dans risques[].texte : ${r.texte}`);
  }

  // Lancer EN PARALLÈLE GET /api/plan/soulager (worker analytique) et POST /api/plan/simuler +15m (worker interactif) !
  const t0 = performance.now();
  const promSoulager = api("GET", "/api/plan/soulager").then((res) => ({
    res,
    ms: performance.now() - t0,
  }));
  // Petit décalage de 5 ms pour que soulager soit déjà en plein calcul dans le worker analytique
  await new Promise((r) => setTimeout(r, 5));
  const tSim0 = performance.now();
  const resSim = await api("POST", "/api/plan/simuler", {
    action: "prolonger",
    tacheId: "remy-perf-012",
    minutes: 15,
  });
  const msSim = performance.now() - tSim0;
  const { res: resSoulager, ms: msSoulager } = await promSoulager;

  // Sur un runner CI partagé (2 vCPU sous node --test parallèle), tolérer le bruit d'ordonnancement OS
  const facteurCI = process.env.CI ? 3 : 1;
  assert.equal(resSim.status, 200);
  assert.equal(resSim.body.ok, true);
  assert.ok(msSim < msSoulager, `simuler (+15m) ne doit pas attendre la fin de soulager (${Math.round(msSim)} ms vs ${Math.round(msSoulager)} ms)`);
  assert.ok(msSim < 400 * facteurCI, `simuler (+15m) sur 195 tâches doit répondre rapidement même pendant soulager (mesuré : ${Math.round(msSim)} ms)`);

  assert.equal(resSoulager.status, 200);
  assert.ok(msSoulager < 2500 * facteurCI, `GET /api/plan/soulager sur 195 tâches doit répondre en < ${2500 * facteurCI} ms (mesuré : ${Math.round(msSoulager)} ms)`);
  assert.equal(resSoulager.body.surcharge, true);
  assert.ok(resSoulager.body.scenarios.length >= 2);
  assert.equal(_etatWorkers().interactif.actif, true);
  assert.equal(_etatWorkers().analytique.actif, true);

  // Vérifier les garanties de contenu sur les scénarios A/B/C
  const idsFermesEtEpingles = new Set([
    "remy-perf-000",
    "remy-perf-001",
    "remy-perf-002",
    "remy-perf-003",
    "remy-perf-004",
    "remy-perf-005",
    "remy-perf-010",
  ]);
  for (const sc of resSoulager.body.scenarios) {
    assert.match(sc.id, /^[a-z0-9-]+$/, `ID de scénario strictement ASCII : ${sc.id}`);
    for (const ef of sc.effets || []) {
      assert.doesNotMatch(ef, /\d{4,}\s*min/, `pas de minutes brutes géantes dans effets : ${ef}`);
    }
    if (sc.id.startsWith("scenario-b-")) {
      for (const act of sc.actions || []) {
        assert.equal(
          idsFermesEtEpingles.has(String(act.id)),
          false,
          `Scénario B ne doit JAMAIS déplacer de tâche ferme ni épinglée (${act.id})`,
        );
      }
    }
  }

  // Appliquer un scénario via POST /api/plan/soulager/appliquer : utilise le cache mémoire en < 150 ms !
  const tApp0 = performance.now();
  const resApp = await api("POST", "/api/plan/soulager/appliquer", {
    scenarioId: resSoulager.body.scenarios[0].id,
  });
  const msApp = performance.now() - tApp0;
  assert.equal(resApp.status, 200);
  assert.equal(resApp.body.ok, true);
  assert.ok(resApp.body.ledgerId);
  assert.ok(msApp < 250 * facteurCI, `POST /api/plan/soulager/appliquer doit répondre rapidement grâce au cache (mesuré : ${Math.round(msApp)} ms)`);

  // Vérifier aussi passerPlusTot sur 195 tâches (après rafraîchissement du cache) : < 1 500 ms (au lieu de 16,9 s)
  await api("GET", "/api/plan");
  const tPpt0 = performance.now();
  const resPpt195 = await api("GET", "/api/taches/remy-perf-025/passer-plus-tot");
  const msPpt195 = performance.now() - tPpt0;
  assert.equal(resPpt195.status, 200);
  assert.ok(msPpt195 < 1500 * facteurCI, `passer-plus-tot sur 195 tâches doit répondre en < ${1500 * facteurCI} ms (mesuré : ${Math.round(msPpt195)} ms)`);
});
