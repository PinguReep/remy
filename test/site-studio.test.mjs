// Tests unitaires et d'intégration de la refonte Studio Desktop & Web :
// - Couleurs fonctionnelles par domaine de vie & badges d'état du plan (tient/juste/casse)
// - Pile d'annulation universelle Ctrl+Z (ui.js)
// - Moteur de géométrie & normalisation du Studio Planification (analyse/studio.js)
// - Super-pouvoirs de la Palette universelle Ctrl+K (palette.js)
// - Badges automatiques de Spotlight Noter & notifications RDV imminents (noter.js, bureau.js)
// - Recherche des nouveaux réglages Bascule / Horaires / .ics / Autonomie & Nouveautés Série 11
process.env.TZ = "Europe/Paris";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const magasin = new Map();
globalThis.localStorage ??= {
  getItem: (k) => (magasin.has(k) ? magasin.get(k) : null),
  setItem: (k, v) => magasin.set(k, String(v)),
  removeItem: (k) => magasin.delete(k),
  clear: () => magasin.clear(),
};

const C = await import("../public/app/couleurs.js");
const UI = await import("../public/app/ui.js");
const ST = await import("../public/app/analyse/studio.js");
const P = await import("../public/app/palette.js");
const N = await import("../public/app/vues/noter.js");
const B = await import("../public/app/bureau.js");
const RR = await import("../public/app/analyse/recherche-reglages.js");
const NV = await import("../public/app/nouveautes.js");
const { apercu } = await import("../public/app/analyse/genre.js");

test("couleurs par domaine de vie : les 5 domaines sont reconnus et distincts du signal d'urgence", () => {
  assert.deepEqual(Object.keys(C.DOMAINES_VIE).sort(), ["bonheur", "musique", "perso", "terrain", "travail"]);
  assert.equal(C.cleDomaine("EP Studio"), "musique");
  assert.equal(C.cleDomaine("Soirée Léa & Hugo"), "bonheur");
  assert.equal(C.cleDomaine("SaaS Atelier"), "travail");
  assert.equal(C.cleDomaine("Appels prospects bêta"), "terrain");
  assert.equal(C.cleDomaine("Restauration coupé"), "perso");

  const domMusique = C.infoDomaine("EP Studio");
  assert.equal(domMusique.id, "musique");
  assert.ok(domMusique.couleur.startsWith("#"));

  assert.equal(C.metaEtatPlan("tient", 40).court, "Tient");
  assert.match(C.metaEtatPlan("juste", 15).court, /Juste/);
  assert.equal(C.metaEtatPlan("casse", -30).etat, "casse");
  assert.equal(C.metaEtatPlan(null), null);
});

test("pile d'annulation universelle Ctrl+Z : dépile dans l'ordre LIFO et ne rejoue jamais deux fois la même entrée", async () => {
  const trace = [];
  UI.enregistrerUndo("Action 1", async () => trace.push("undo-1"));
  UI.enregistrerUndo("Action 2", async () => trace.push("undo-2"));
  assert.equal(UI.dernierUndo()?.libelle, "Action 2");
  assert.equal(await UI.annulerDerniereAction(), true);
  assert.deepEqual(trace, ["undo-2"]);
  assert.equal(await UI.annulerDerniereAction(), true);
  assert.deepEqual(trace, ["undo-2", "undo-1"]);
});

test("Studio Planification : normalisation tolérante, créneaux libres, filtres par horaire et accrochage 15 min", () => {
  const lundiMatin = new Date(2026, 11, 7, 9, 0, 0).getTime();
  const modele = ST.normaliserPlanStudio({
    ancreMs: lundiMatin,
    mode: "3jours",
    plan: {
      sourceTaches: "remy",
      sourceAgenda: "remy",
      placements: [
        {
          id: "t1",
          titre: "Maquetter SaaS Atelier",
          projet: "SaaS Atelier",
          horaire: "travail",
          debut: new Date(2026, 11, 7, 9, 30).toISOString(),
          fin: new Date(2026, 11, 7, 11, 0).toISOString(),
          epingle: true,
          etatPlan: "tient",
          chunkIndex: 1,
          chunkTotal: 2,
          pourquoi: { regle: "R0", texte: "Épinglée le matin" },
        },
        {
          type: "rdv",
          id: "ev1",
          titre: "Revue avec Léa",
          debut: new Date(2026, 11, 7, 14, 0).toISOString(),
          fin: new Date(2026, 11, 7, 15, 0).toISOString(),
          fixe: true,
        },
      ],
      nonPlacees: [{ id: "np1", titre: "Choisir vinyle", projet: "EP Studio", duree: 30 }],
    },
  });

  assert.equal(modele.jours.length, 3);
  assert.equal(modele.jours[0].items.length, 2);
  assert.deepEqual(modele.jours[0].items[0].morceau, { index: 1, total: 2 });
  assert.ok(modele.jours[0].creneauxLibres.some((c) => c.dureeMin >= 60), "créneaux libres détectés entre 11h et 14h");
  assert.equal(modele.nonPlacees.length, 1);

  // Filtre par horaire nommé : atténue les autres domaines et garde le RDV en repère
  const filtresMusique = ST.filtrerBlocsHoraire(modele.jours[0].items, "musique", modele.horairesNommes);
  assert.equal(filtresMusique[0].attenue, true, "tâche Travail atténuée sous filtre Musique");
  assert.equal(filtresMusique[1].attenue, true, "RDV fixe gardé en repère discret");

  // Glisser-déposer accroché au quart d'heure sur la 2e colonne
  const glisse = ST.cibleGlissementGrille({
    clientX: 450,
    clientY: 200,
    rectCols: { left: 100, top: 100, width: 900, height: 700 },
    jours: modele.jours,
    h0: 8,
    h1: 20,
    pxParHeure: 60,
    decalageY: 0,
    dureeMin: 45,
  });
  assert.equal(glisse.idxJour, 1, "2e colonne sur 3");
  assert.equal(new Date(glisse.debut).getMinutes() % 15, 0, "accrochage strict à 15 min");
  assert.equal(glisse.dureeMin, 45);

  // Poignée basse de redimensionnement par pas de 15 min
  const redim = ST.cibleRedimensionnementBloc({
    clientY: 252,
    rectCol: { top: 100 },
    debutMs: new Date(2026, 11, 7, 9, 0).getTime(),
    jourDebutMs: new Date(2026, 11, 7, 0, 0).getTime(),
    h0: 8,
    h1: 20,
    pxParHeure: 60,
  });
  assert.equal(redim.dureeMin, 90, "9h00 → ~10h32 s'accroche à 90 min");
});

test("Palette universelle Ctrl+K : trouve le Studio, Premier domino, Soulager, Incubateur, Bascule et Autonomie", () => {
  const routes = [];
  const contexte = { aller: (r) => routes.push(r), noter: () => {} };
  const vues = [
    { id: "aujourdhui", titre: "Aujourd'hui", icone: "aujourdhui" },
    { id: "plan", titre: "Studio", icone: "studio" },
  ];
  const base = P.lignesDeBase({ contexte, vues, sait: () => true });
  const titres = (q) => P.filtrer(base, q).map((e) => e.titre);

  assert.ok(titres("domino").includes("Premier domino (5 min)"));
  assert.ok(titres("soulager").includes("Soulager ma semaine (Scénarios A/B/C)"));
  assert.ok(titres("incubateur").includes("Incubateur d'idées"));
  assert.ok(titres("bascule").includes("Bascule Motion / Google & Horaires nommés"));
  assert.ok(titres("autonomie").includes("Autonomie par famille d'actions"));

  base.find((e) => e.titre === "Soulager ma semaine (Scénarios A/B/C)").faire();
  base.find((e) => e.titre === "Incubateur d'idées").faire();
  assert.deepEqual(routes, ["plan/soulager", "projets/incubateur"]);
});

test("Spotlight Noter & notifications Bureau : badges automatiques et RDV imminents", () => {
  const bCourse = N.badgeAutomatiqueNoter("tomates, lait, café", apercu("tomates, lait, café"));
  assert.equal(bCourse.libelle, "Course · Liste");

  const bRdv = N.badgeAutomatiqueNoter("RDV dentiste demain 14h", apercu("RDV dentiste demain 14h"));
  assert.equal(bRdv.libelle, "RDV · Agenda");
  assert.equal(bRdv.estRdv, true);

  const bIdee = N.badgeAutomatiqueNoter("Idée : pont audio pour EP Studio", apercu("Idée : pont audio pour EP Studio"));
  assert.equal(bIdee.libelle, "Idée · Incubateur");

  const now = Date.now();
  const { notifications } = B.rdvImminentsADire([
    { id: "e1", titre: "Revue Léa & Hugo", debut: now + 7 * 60e3, lieu: "Visio" },
    { id: "e2", titre: "Plus tard", debut: now + 45 * 60e3 },
  ], { maintenant: now });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].titre, "Revue Léa & Hugo");
  assert.match(notifications[0].corps, /Dans 7 min/);
});

test("Réglages & Nouveautés Série 11 : Bascule, Horaires, .ics et Autonomie sont indexés", () => {
  const ctx = { capacites: new Set(["plan-studio-v1", "focus-domino-v1", "incubateur-v1"]), reglages: {}, bureau: true };
  const trouver = (q) => RR.chercher(q, ctx).entrees.map((e) => e.id);
  assert.ok(trouver("bascule motion").includes("bascule.motion"));
  assert.ok(trouver("horaires nommés").includes("horaires.nommes"));
  assert.ok(trouver("abonnement ics").includes("agenda.ics"));
  assert.ok(trouver("autonomie").includes("autonomie"));

  const s11 = NV.CATALOGUE.filter((e) => e.serie === 11).map((e) => e.id);
  assert.deepEqual(s11, ["studio-planification", "focus-et-domino", "incubateur-et-bascule"]);

  // Contrat serveur horaires-remy.js : { categorieVie, plages: { monday..sunday: [{ start, end }] } }
  const norm = ST.normaliserHoraires({
    horaires: [{ id: "h-mus", nom: "Soirées Studio", categorieVie: "musique", plages: { monday: [], tuesday: [{ start: "18:30", end: "20:30" }], sunday: [] } }],
  });
  assert.equal(norm[0].domaine, "musique");
  assert.deepEqual(norm[0].jours, [2]);
  const encode = ST.encoderHoraireServeur(norm[0]);
  assert.equal(encode.categorieVie, "musique");
  assert.equal(encode.plages.tuesday[0].start, "18:30");
  assert.deepEqual(encode.plages.monday, []);
});

test("contrats API moteur-serveur : autonomie (regles), bascule/reglages (.ics, relireGoogle, sourceActuelle) et undo Soulager (ledgerId)", () => {
  const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const reglagesSrc = fs.readFileSync(path.join(racine, "public/app/vues/reglages.js"), "utf8");
  const studioSrc = fs.readFileSync(path.join(racine, "public/app/vues/studio.js"), "utf8");

  // 1. PUT /api/autonomie envoie bien regles + famille + niveau
  assert.match(reglagesSrc, /remplacer\("\/api\/autonomie",\s*\{\s*regles:\s*mapNiveaux,\s*famille:\s*fam\.id,\s*niveau:\s*nouvNiveau/);
  // 2. Bascule lit sourceActuelle & nonReprises?.recurrentesCount, sauvegarde relireGoogle via PUT /api/reglages, et lit agendaIcsCle/agendaIcsUrl
  assert.match(reglagesSrc, /mBrut\.sourceActuelle/);
  assert.match(reglagesSrc, /mBrut\.nonReprises\?\.recurrentesCount/);
  assert.match(reglagesSrc, /gBrut\.sourceActuelle/);
  assert.match(reglagesSrc, /remplacer\("\/api\/reglages",\s*\{\s*relireGoogle:\s*val\s*\}\)/);
  assert.match(reglagesSrc, /regl\.agendaIcsCle/);
  assert.match(reglagesSrc, /regl\.agendaIcsUrl/);
  // 3. Annuler Soulager utilise POST /api/motion/undo { id: ledgerId } et jamais /api/plan/soulager/defaire
  assert.doesNotMatch(studioSrc, /\/api\/plan\/soulager\/defaire/);
  assert.match(studioSrc, /ecrire\("\/api\/motion\/undo",\s*\{\s*id:\s*ledgerId\s*\}\)/);
});

test("RÉGRESSION Vague 3 : Studio éclate chaque chunk en bloc distinct rattaché au même tacheId et garantit 0 px de collision sur blocs 15 min", () => {
  const jour = new Date(2026, 11, 1, 8, 0, 0).getTime();
  const modele = ST.normaliserPlanStudio({
    ancreMs: jour,
    mode: "semaine",
    plan: {
      sourceTaches: "remy",
      sourceAgenda: "remy",
      placements: [
        {
          id: "t-webhooks",
          titre: "Migrer webhooks Stripe",
          projet: "SaaS Atelier",
          horaire: "travail",
          debut: new Date(2026, 11, 1, 9, 0).getTime(),
          fin: new Date(2026, 11, 1, 15, 30).getTime(),
          duree: 240,
          chunks: [
            { scheduledStart: new Date(2026, 11, 1, 9, 0).toISOString(), scheduledEnd: new Date(2026, 11, 1, 11, 30).toISOString() },
            { scheduledStart: new Date(2026, 11, 1, 14, 0).toISOString(), scheduledEnd: new Date(2026, 11, 1, 15, 30).toISOString() },
          ],
        },
        {
          type: "rdv",
          id: "rdv-midi",
          titre: "Déjeuner client",
          debut: new Date(2026, 11, 1, 12, 0).getTime(),
          fin: new Date(2026, 11, 1, 13, 30).getTime(),
          fixe: true,
        },
        { id: "c1", titre: "Tri rapide", debut: new Date(2026, 11, 1, 17, 0).getTime(), fin: new Date(2026, 11, 1, 17, 15).getTime(), duree: 15 },
        { id: "c2", titre: "Commander visserie", debut: new Date(2026, 11, 1, 17, 15).getTime(), fin: new Date(2026, 11, 1, 17, 30).getTime(), duree: 15 },
        { id: "c3", titre: "Relancer devis", debut: new Date(2026, 11, 1, 17, 30).getTime(), fin: new Date(2026, 11, 1, 17, 45).getTime(), duree: 15 },
      ],
    },
  });

  const itemsJour = modele.jours[0].items;
  const morceauxWebhooks = itemsJour.filter((x) => x.tacheId === "t-webhooks");
  assert.equal(morceauxWebhooks.length, 2, "2 blocs distincts au lieu d'un span géant de 6h30");
  assert.deepEqual(morceauxWebhooks.map((m) => m.morceau), [{ index: 1, total: 2 }, { index: 2, total: 2 }]);
  assert.equal(morceauxWebhooks[0].dureeTache, 240);

  const disps = ST.disposerColonneJour(modele.jours[0], [8, 20], ST.PX_PAR_HEURE);
  const dispRdv = disps.find((d) => d.bloc.id === "rdv-midi");
  assert.equal(dispRdv.totalCouloirs, 1, "le RDV du milieu n'est plus écrasé en couloir étroit");

  const courts = disps.filter((d) => ["c1", "c2", "c3"].includes(d.bloc.id)).sort((a, b) => a.top - b.top);
  assert.equal(courts.length, 3);
  for (let i = 0; i < courts.length; i++) {
    assert.equal(courts[i].compact, true, "mode compact activé sur les blocs 15 min");
    if (i + 1 < courts.length) {
      assert.ok(courts[i].top + courts[i].height <= courts[i + 1].top - 2, `0 px de collision entre ${courts[i].bloc.id} et ${courts[i + 1].bloc.id}`);
    }
  }
});

test("RÉGRESSION Vague 3 : Palette Ctrl+K indexe toutes les tâches actives (Studio + Focus 5 min)", () => {
  const routes = [];
  const contexte = { aller: (r) => routes.push(r) };
  const tachesPalette = P.lignesTachesActives({
    contexte,
    plan: {
      placements: [
        { id: "t-joint", titre: "Monter joint culasse Coupé", projet: "Restauration Coupé", debut: new Date(2026, 11, 4, 12, 30).getTime(), duree: 90 },
        { id: "t-tarifs", titre: "Refondre grille tarifaire B2B", projet: "SaaS Atelier", debut: new Date(2026, 11, 2, 10, 0).getTime(), duree: 60 },
      ],
      nonPlacees: [{ id: "t-sans", titre: "Choisir cordes baryton", projet: "EP Studio" }],
    },
  });
  const base = P.lignesDeBase({ contexte, vues: [{ id: "aujourdhui", titre: "Aujourd'hui", icone: "aujourdhui" }], sait: () => true });
  const tout = [...base, ...tachesPalette];

  const resJoint = P.filtrer(tout, "joint culasse");
  assert.ok(resJoint.length >= 2);
  assert.equal(resJoint[0].titre, "Monter joint culasse Coupé");
  assert.match(resJoint[0].detail, /Restauration Coupé/);
  resJoint[0].faire();
  assert.deepEqual(routes, ["plan/tache/t-joint"]);

  const resFocus = P.filtrer(tout, "focus grille tarifaire");
  assert.equal(resFocus[0].titre, "Focus 5 min · Refondre grille tarifaire B2B");

  // À vide, les tâches individuelles ne polluent pas la palette par défaut
  assert.equal(P.filtrer(tout, "").some((e) => e.groupe === "Tâches"), false);
});

test("RÉGRESSION Vague 3 : Noter Spotlight V2 (RDV agenda Rémy + libellés 100 % Rémy) & résilience ViewTransition / Nouveautés / Mobile CSS", async () => {
  const now = new Date(2026, 11, 1, 10, 0);
  const apRdv = apercu("RDV ophtalmo jeudi 15h", { maintenant: now });
  assert.equal(N.estCaptureRdvAgenda(apRdv, "RDV ophtalmo jeudi 15h", { agenda: true }), true);
  assert.equal(N.libelleActionNoter(apRdv.genre, { sourceTaches: "remy", rdvAgenda: true }), "Créer le rendez-vous");
  assert.match(N.phraseApercu(apRdv, "RDV ophtalmo jeudi 15h", { maintenant: now, agenda: true, sourceAgenda: "remy" }), /^Rendez-vous → Agenda de Rémy/);

  const apTache = apercu("Préparer devis client Martin", { maintenant: now });
  assert.equal(N.libelleActionNoter("tache", { sourceTaches: "remy" }), "Ajouter à Rémy");
  assert.equal(N.phraseApercu(apTache, "Préparer devis client Martin", { maintenant: now, sourceTaches: "remy" }), "Tâche → Rémy lui trouvera un créneau");

  // ViewTransition skippée ne provoque aucun rejet non capturé
  const origDoc = globalThis.document;
  globalThis.document = {
    startViewTransition: (cb) => {
      const done = Promise.resolve().then(cb);
      return {
        ready: Promise.reject(new Error("Transition was skipped")),
        finished: Promise.reject(new Error("Transition was skipped")),
        updateCallbackDone: done,
      };
    },
  };
  let appele = 0;
  await UI.avecTransitionVue(() => { appele += 1; });
  globalThis.document = origDoc;
  assert.equal(appele, 1);

  // Nouveautés : auLancement ne s'ouvre pas si l'utilisateur a déjà interagi
  magasin.clear();
  NV.auLancement({ sait: () => true, dejaInteragi: () => true });
  assert.equal(NV.modele({ sait: () => true }).aMontrer().length > 0, true, "les nouveautés restent à découvrir sans avoir surgi par-dessus l'interaction");

  // Mobile 430x932 : grille 5 colonnes .pas-dix et min-height 44px dans atelier.css
  const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const css = fs.readFileSync(path.join(racine, "public/app/atelier.css"), "utf8");
  assert.match(css, /@media\s*\(max-width:\s*560px\)[\s\S]*?\.pas-dix\s*\{\s*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.frise-creneau-libre\s*\{\s*min-height:\s*44px/);
  assert.match(css, /\.bascule\s+input\s*\{[^}]*min-height:\s*44px/);
});
