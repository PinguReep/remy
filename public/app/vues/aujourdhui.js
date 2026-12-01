// Aujourd'hui — lecture exécutive en 5 secondes :
// - En-tête calme avec indicateur de charge réelle, alerte de dispersion si > 3
//   projets phares actifs, bandeau « Soulager ma semaine » si une échéance casse,
//   et conseil tactique tranché du Directeur de cabinet.
// - Carte héroïque « Maintenant » : domaine de vie, projet, statut du plan
//   (tient/juste/casse), morceau (1/2), motif `pourquoi`, vraie barre de temps
//   restant (avec dépassement explicite si débordé), Terminer (relais « Et
//   maintenant ? »), Premier domino (5 min), Mode Focus plein écran, +5/+15/+30
//   avec aperçu d'impact en direct (`POST /api/plan/simuler`), Pas maintenant.
// - À droite sur grand écran : frise horaire proportionnelle du jour en direct
//   (créneaux libres, statut tient/juste/casse, morceaux 1/2, pourquoi, RDV
//   protégés et épingles R0), menacées et vue 7 jours.
import { api, ecrire, seg, sait, evenements } from "../api.js";
import { h, ajouterA, vider, icone, bouton, dire, direErreur, squelette, blocErreur, vide, heure, jourLong, duree, occupe, local } from "../ui.js";
import { couleurProjet, couleurBloc, infoDomaine, metaEtatPlan } from "../couleurs.js";
import { gerer, terminer, decaler, commencer, prolonger, pasMaintenant, simulerPlan, choixTache, choixActivite, resteSur, finEffective, estActivite, marquerFaite, cochees, renoncerCochee, suivreFileCochees, chargerEtiquettes, nomsEtiquettes, preparerQuestion } from "./gerer.js";
import { phraseMotion, motionFrais, ALERTES_MOTION, REESSAI_MOTION } from "../analyse/motion.js";
import { BROUILLONS, titreFilJournee, sansCochees, detailLigne, detailTache, marqueBloquee, marqueDebloque, plusEnRetard, estPerimee, phraseRafraichi, phrasesSources, phraseGestes, phraseCaptures, carteConnaissance } from "../analyse/journee.js";
import * as fileEnvoi from "../file-envoi.js";
import { creerConseil } from "./conseil.js";
import { creerSemaine } from "./semaine.js";
import { ouvrirFocus, sessionFocusCourante } from "./focus.js";

let racine;
let donnees = null; // dashboard
let semaine = null; // Demain et les 7 jours, « À l'échelle » (vues/semaine.js)
let journeeEntiere = false; // « Toute la journée » déplié
let menaceesTout = false;
let erreur = null;
let masquees = new Set(); // lignes retirées tout de suite (Terminer, trancher)
let minuteurHorloge = null;
let minuteurLecture = null;
let ctx;
let enLecture = null;
let conseil = null; // la carte « Conseil du moment » (vues/conseil.js)
let desabonnerCochees = null;
let desabonnerFile = null;
let misAJour = null; // quand la journée affichée a été lue
let choixSimMaintenant = null; // { id, minutes } pour l'aperçu +5/+15/+30 en direct

const zones = {};

export default {
  async monter(el, args, contexte) {
    racine = el;
    ctx = contexte;
    masquees = new Set();
    choixSimMaintenant = null;
    const maintenant = new Date();
    const titre = h("div", { class: "titres" },
      h("div", { class: "sur-titre" }, jourLong(maintenant.getTime())),
      h("h1", { class: "titre-ecran" }, salutation(maintenant)));
    const btnStudio = bouton("Studio", { classe: "papier", icone: "studio", kbd: "P", titre: "Ouvrir le Studio Planification (P)", onclick: () => ctx.aller("plan") });
    const rafraichir = bouton("Rafraîchir", { classe: "papier", icone: "rafraichir", titre: "Relire le planning et l'agenda", onclick: (e) => occupe(e.currentTarget, () => charger({ frais: true })) });
    const noter = bouton("Noter", { classe: "plein", icone: "plus", kbd: "N", onclick: () => ctx.noter() });
    const historique = sait("historique-v1") || sait("historique-v2")
      ? bouton("", { classe: "papier icone", icone: "horloge", etiquette: "Historique des actions", titre: "Historique des actions", onclick: () => ctx.aller("projets/historique") })
      : null;
    actionsEntete = h("div", { class: "actions-entete" }, historique, btnStudio, rafraichir, noter);

    for (const k of ["meta", "motion", "alertes", "conseil", "maintenant", "rappels", "menacees", "rituel", "journee", "retards", "semaine", "trancher", "connaissance"]) {
      zones[k] = h("div", { class: `auj-zone zone-${k}` });
    }

    // Sur grand écran : à gauche décider & agir (Conseil tactique, Maintenant, Rappels, Rituels, À trancher, Retards),
    // à droite la frise horaire proportionnelle du jour en direct, les échéances menacées et les 7 jours.
    vider(el,
      h("header", { class: "entete-ecran" }, titre, actionsEntete),
      zones.meta,
      zones.motion,
      zones.alertes,
      h("div", { class: "auj-grille" },
        h("div", { class: "auj-colonne principale" }, zones.conseil, zones.maintenant, zones.rappels, zones.rituel, zones.trancher, zones.retards, zones.connaissance),
        h("div", { class: "auj-colonne laterale" }, zones.journee, zones.menacees, zones.semaine)));

    ajouterA(zones.maintenant, h("section", { class: "carte maintenant" }, squelette([0.3, 0.8, 0.5], true)));
    ajouterA(zones.journee, h("section", { class: "carte" }, squelette([0.5, 0.9, 0.9, 0.7])));

    conseil?.arreter();
    conseil = creerConseil(ctx, { journee: journeeVue, ouvrirGerer: (e) => gerer(e, gestesDe(e)), surChange: () => majModules({ seulement: "boite" }) });
    vider(zones.conseil, conseil.carte);
    semaine = creerSemaine(ctx, { journee: journeeVue, gestes: gestesDe });
    vider(zones.semaine, semaine.carte);

    evenements.addEventListener("remy:sujets", surSujets);
    desabonnerCochees?.();
    desabonnerCochees = cochees.surChangement(() => {
      if (racine?.isConnected && donnees) redessiner();
      semaine?.dessiner();
    });
    suivreFileCochees({ apres });
    desabonnerFile?.();
    desabonnerFile = fileEnvoi.surChangement(() => {
      if (racine?.isConnected) dessinerEtat();
    });
    if (sait("etiquettes-v1")) chargerEtiquettes().then(() => { if (racine?.isConnected && donnees) redessiner(); }).catch(() => {});
    modulesPrets = monterModules();
    await charger();
    ouvrirRoute(args);

    clearInterval(minuteurHorloge);
    minuteurHorloge = setInterval(() => {
      if (document.visibilityState === "visible" && donnees) {
        dessinerMaintenant();
        dessinerJournee();
        dessinerRepereCharge();
        conseil?.dessiner();
      }
    }, 30e3);
    clearInterval(minuteurLecture);
    minuteurLecture = setInterval(() => {
      if (document.visibilityState === "visible") charger({ discret: true });
    }, 5 * 60e3);
  },
  demonter() {
    clearInterval(minuteurHorloge);
    clearInterval(minuteurLecture);
    clearTimeout(relectureBientot);
    conseil?.arreter();
    evenements.removeEventListener("remy:sujets", surSujets);
    desabonnerCochees?.();
    desabonnerCochees = null;
    desabonnerFile?.();
    desabonnerFile = null;
  },
  actualiser() {
    charger({ discret: true });
  },
  suivre(args) {
    ouvrirRoute(args);
  },
};

const surSujets = () => charger({ discret: true });

const MODULES_ACCUEIL = { boite: "./boite.js", trancher: "./trancher.js", rappels: "./rappels.js" };
let accueil = {};
let modulesPrets = null;
let actionsEntete = null;

async function chargerModule(nom, fabrique) {
  try {
    const m = await import(MODULES_ACCUEIL[nom]);
    if (typeof m[fabrique] !== "function") throw new Error(`${fabrique} absent de ${MODULES_ACCUEIL[nom]}`);
    return m[fabrique](ctx, { relire: () => charger({ discret: true }) });
  } catch (err) {
    console.warn(`Aujourd'hui : le module ${nom} n'est pas chargé.`, err);
    return null;
  }
}

async function monterModules() {
  const [boite, trancher, rappels] = await Promise.all([
    chargerModule("boite", "creerBoite"),
    chargerModule("trancher", "creerTrancher"),
    chargerModule("rappels", "creerRappelsDuJour"),
  ]);
  accueil = { boite, trancher, rappels };
  if (!racine?.isConnected) return;
  if (boite?.bouton) actionsEntete?.prepend(boite.bouton);
  if (boite?.carte) vider(zones.rituel, boite.carte);
  if (trancher?.carte) vider(zones.trancher, trancher.carte);
  if (rappels?.carte) vider(zones.rappels, rappels.carte);
  if (donnees || erreur) majModules({ erreur });
}

function majModules({ frais = false, seulement = null, erreur = null } = {}) {
  const affiche = conseil?.affiche() || null;
  for (const [nom, m] of Object.entries(accueil)) {
    if (!m?.maj || (seulement && nom !== seulement)) continue;
    try {
      m.maj(nom === "boite" ? { dashboard: donnees, conseil: affiche, frais, erreur } : { dashboard: donnees, frais, erreur });
    } catch (err) {
      console.warn(`Aujourd'hui : le module ${nom} n'a pas pu se mettre à jour.`, err);
    }
  }
}

async function ouvrirRoute(args = []) {
  const [quoi, arg] = args || [];
  if (!quoi) return;
  history.replaceState(null, "", "#/aujourdhui");
  await modulesPrets;
  const absent = () => dire("Cette fenêtre n'a pas pu se charger : recharge la page (Ctrl+R).", { genre: "erreur" });
  if (["boite", "briefing", "bilan", "nuit"].includes(quoi)) {
    if (accueil.boite?.ouvrir) accueil.boite.ouvrir(quoi, arg);
    else absent();
  } else if (["trancher", "revue", "retards"].includes(quoi)) {
    if (accueil.trancher?.ouvrir) accueil.trancher.ouvrir(quoi);
    else absent();
  } else if (quoi === "echelle") {
    semaine?.ouvrir(arg || "aujourdhui");
  } else if (quoi === "soulager") {
    import("./studio.js").then((m) => m.ouvrirSoulager({ apres: () => charger({ discret: true }), contexte: ctx })).catch(absent);
  } else if (quoi === "focus" || quoi === "domino") {
    const p = prochain(journeeVue(), Date.now());
    const cible = p.e || p.t || { id: null, titre: "Concentration", duree: quoi === "domino" ? 5 : 25 };
    ouvrirFocus({ tache: cible, mode: quoi === "domino" ? "domino5" : "focus", apres });
  } else if (quoi === "connaissance") {
    const b = zones.connaissance?.querySelector("button");
    if (b) {
      zones.connaissance.scrollIntoView({ block: "center", behavior: "smooth" });
      b.focus({ preventScroll: true });
    } else if (donnees?.setup) dire("Faire connaissance est terminé : Rémy continue d'apprendre en te parlant.");
    else dire("Faire connaissance n'a pas pu être lu : rafraîchis Aujourd'hui, puis réessaie.", { genre: "erreur" });
  }
}

function salutation(d) {
  const hh = d.getHours();
  return hh < 5 ? "Bonne nuit" : hh < 12 ? "Bonjour" : hh < 18 ? "Bon après-midi" : "Bonsoir";
}

async function charger({ frais = false, discret = false } = {}) {
  if (enLecture) return enLecture;
  enLecture = (async () => {
    const [d] = await Promise.allSettled([api(`/api/dashboard${frais ? "?frais=1" : ""}`, { delai: 45000 })]);
    if (d.status === "fulfilled") {
      donnees = d.value;
      erreur = null;
      misAJour = Date.now();
    } else {
      erreur = d.reason;
      if (!discret || !donnees) donnees = donnees || null;
    }
    masquees = new Set();
    toutDessiner();
    majModules({ frais, erreur: d.status === "rejected" ? d.reason : null });
    semaine?.maj({ frais });
    if (frais && d.status === "fulfilled" && !estPerimee(donnees?.journee)) {
      const m = donnees?.journee?.motion;
      const enModeRemy = donnees?.systeme?.taches === "remy";
      if (enModeRemy || motionFrais(m)) dire("À jour.", { duree: 1500 });
      else dire(phraseMotion(m) || m?.raison || "Motion n'a pas pu être relu : la journée affichée date d'avant.", { genre: ALERTES_MOTION.has(m?.etat) ? "erreur" : "info" });
    } else if (frais && d.status === "rejected") {
      direErreur(d.reason, () => charger({ frais: true }), "Pas rafraîchi");
    }
  })().finally(() => {
    enLecture = null;
    if (racine?.isConnected) dessinerEtat();
  });
  return enLecture;
}

const RELIRE_BIENTOT = 35e3;
let relectureBientot = null;
const apres = () => {
  setTimeout(() => {
    if (racine?.isConnected) charger({ discret: true });
  }, 600);
  clearTimeout(relectureBientot);
  relectureBientot = setTimeout(() => {
    relectureBientot = null;
    if (racine?.isConnected && document.visibilityState === "visible") charger({ discret: true });
  }, RELIRE_BIENTOT);
};

function toutDessiner() {
  if (!racine?.isConnected) return;
  const perimee = Boolean(donnees) && estPerimee(donnees.journee);
  racine.classList.toggle("auj-perimee", perimee);
  if (perimee) {
    vider(zones.maintenant, h("section", { class: "carte" }, vide(null, "Cette page date d'un autre jour : Rémy doit la rafraîchir.",
      bouton("Rafraîchir", { classe: "plein", icone: "rafraichir", onclick: (ev) => occupe(ev.currentTarget, () => charger({ frais: true })) }))));
    dessinerEtat();
    return;
  }
  if (!donnees && erreur) {
    vider(zones.maintenant, h("section", { class: "carte" }, blocErreur(erreur, () => charger())));
    vider(zones.journee);
    vider(zones.retards);
    vider(zones.meta);
    vider(zones.alertes);
  } else {
    dessinerRepereCharge();
    dessinerBandeauxExecutifs();
    dessinerMaintenant();
    dessinerJournee();
    dessinerRetards();
  }
  dessinerEtat();
  dessinerMenacees();
  dessinerConnaissance();
  semaine?.dessiner();
  dessinerConseil();
}

// --- Repères exécutifs en 5 secondes : charge réelle du jour, source active, Focus, projets phares ---
function dessinerRepereCharge() {
  const j = journeeVue();
  if (!j) return vider(zones.meta);
  const items = j.items || [];
  const maintenant = Date.now();
  const minTachesRestantes = items
    .filter((e) => e.type === "tache" && !e.fait && finEffective(e) > maintenant)
    .reduce((acc, e) => acc + Math.max(5, Math.round((finEffective(e) - Math.max(e.debut, maintenant)) / 60e3)), 0);
  const nbRdv = items.filter((e) => e.type === "rdv" && finEffective(e) > maintenant).length;
  const cassees = items.filter((e) => e.etatPlan === "casse").length;
  const justes = items.filter((e) => e.etatPlan === "juste").length;
  const sys = donnees?.systeme || {};
  const nbPhares = sys.projetsActifsCount;
  const focus = sys.focusActif || sessionFocusCourante();

  const pilules = [];
  if (minTachesRestantes > 0 || nbRdv > 0) {
    const etatCharge = cassees > 0 ? "alerte" : justes > 0 ? "juste" : "tient";
    pilules.push(h("span", { class: `pilule-exec ${etatCharge}` },
      icone(cassees > 0 ? "alerte" : justes > 0 ? "sablier" : "coche"),
      h("strong", null, minTachesRestantes > 0 ? `${duree(minTachesRestantes)} de tâches` : " Tâches bouclées"),
      nbRdv > 0 ? h("span", null, `· ${nbRdv} RDV fixe${nbRdv > 1 ? "s" : ""}`) : null));
  }
  if (typeof nbPhares === "number" && nbPhares > 0) {
    const disperse = Boolean(sys.alerteDispersion || nbPhares > 3);
    pilules.push(h("button", {
      type: "button",
      class: `pilule-exec${disperse ? " alerte" : ""}`,
      onclick: () => ctx.aller("projets"),
      title: disperse ? "Plus de 3 projets actifs dispersent l'attention : arbitrer dans Projets" : "Voir tes projets phares",
    }, icone(disperse ? "alerte" : "cible"), `${nbPhares} projet${nbPhares > 1 ? "s" : ""} actif${nbPhares > 1 ? "s" : ""}${disperse ? " · Dispersion" : ""}`));
  }
  if (sys.taches === "remy") {
    pilules.push(h("button", { type: "button", class: "pilule-exec tient", onclick: () => ctx.aller("plan") },
      icone("studio"), "Moteur Rémy actif"));
  }
  const titreFocus = focus?.titre || focus?.tacheTitre;
  if (titreFocus && focus?.active !== false) {
    pilules.push(h("button", { type: "button", class: "pilule-exec juste", onclick: () => ouvrirFocus({ tache: { id: focus.tacheId, titre: titreFocus, duree: focus.prevuMin || 25 }, mode: focus.mode || "focus", apres }) },
      icone("domino"), `Focus : ${titreFocus}`));
  }
  vider(zones.meta, pilules.length ? h("div", { class: "auj-meta-barre", role: "region", "aria-label": "Charge et cap du jour" }, pilules) : null);
}

// --- Bandeaux d'arbitrage exécutif : Dispersion (> 3 projets) & Surcharge (« Soulager ma semaine ») ---
function dessinerBandeauxExecutifs() {
  const sys = donnees?.systeme || {};
  const items = journeeVue()?.items || [];
  const cassees = items.filter((e) => e.etatPlan === "casse");
  const nonPlacees = donnees?.journee?.nonPlacees || donnees?.nonPlacees || [];
  const bandeaux = [];

  if (cassees.length > 0 || nonPlacees.length > 0) {
    const nb = cassees.length + nonPlacees.length;
    bandeaux.push(h("section", { class: "bandeau-executif danger", "aria-label": "Soulager la semaine" },
      h("div", { class: "corps-exec" },
        h("span", { class: "ic-ronde" }, icone("soulager")),
        h("div", null,
          h("strong", null, cassees.length ? `${cassees.length} échéance${cassees.length > 1 ? "s" : ""} ferme${cassees.length > 1 ? "s" : ""} ne tient plus dans ta semaine` : `${nb} tâche${nb > 1 ? "s" : ""} ne rentre${nb > 1 ? "nt" : ""} pas dans tes horaires`),
          h("p", null, "Rémy a préparé 3 scénarios d'arbitrage (A / B / C) sans rien décider à ta place."))),
      bouton("Soulager ma semaine", { classe: "signal", icone: "soulager", onclick: () => import("./studio.js").then((m) => m.ouvrirSoulager({ apres: () => charger({ discret: true }), contexte: ctx })) })));
  }

  if (sys.alerteDispersion || (typeof sys.projetsActifsCount === "number" && sys.projetsActifsCount > 3)) {
    const texteDisp = typeof sys.alerteDispersion === "string"
      ? sys.alerteDispersion
      : `Tu mènes ${sys.projetsActifsCount} projets actifs de front (cible : 3 max). Mets les idées secondaires en sommeil dans l'Incubateur.`;
    bandeaux.push(h("section", { class: "bandeau-executif", "aria-label": "Alerte dispersion" },
      h("div", { class: "corps-exec" },
        h("span", { class: "ic-ronde" }, icone("incubateur")),
        h("div", null,
          h("strong", null, "Attention dispersée : protège tes 3 priorités phares"),
          h("p", null, texteDisp))),
      bouton("Arbitrer dans l'Incubateur", { classe: "papier", icone: "incubateur", onclick: () => ctx.aller("projets/incubateur") })));
  }

  vider(zones.alertes, bandeaux);
}

// --- Le bandeau d'état réseau / sources ---
function ligneEtat(texte, { alerte = true, reessayer = null } = {}) {
  return h("div", { class: `bandeau-motion etat-ligne${alerte ? " alerte" : ""}`, role: alerte ? "alert" : "status" },
    icone(alerte ? "alerte" : "horloge"), h("span", { class: "msg" }, texte),
    reessayer ? boutonReessayer(reessayer) : null);
}
function boutonReessayer(faire) {
  const b = bouton(enLecture ? "…" : "Réessayer", { classe: "papier petit", icone: "rafraichir", onclick: async (ev) => {
    const btn = ev.currentTarget;
    const lib = btn.querySelector(".lib");
    if (lib) lib.textContent = "…";
    await occupe(btn, faire);
    if (btn.isConnected && lib) lib.textContent = "Réessayer";
  } });
  if (enLecture) b.disabled = true;
  return b;
}
const relireFrais = () => charger({ frais: true });

function dessinerEtat() {
  const lignes = [];
  const file = fileEnvoi.liste();
  const captures = phraseCaptures(file);
  if (captures) {
    lignes.push(h("button", { type: "button", class: "bandeau-motion etat-ligne etat-captures", "aria-label": `${captures.texte}. Ouvre la liste de ce qui attend Rémy.`, onclick: () => ctx.aller("reglages/file") },
      icone(captures.aRevoir ? "alerte" : "plateauEnvoi", captures.aRevoir ? "danger" : "signal"), h("span", { class: "msg" }, captures.texte),
      h("span", { class: "voir" }, "Voir"), icone("chevron")));
  }
  const j = donnees?.journee;
  const enErreur = Boolean(donnees && erreur);
  if (enErreur) lignes.push(ligneEtat(phraseRafraichi(erreur, misAJour), { reessayer: () => charger() }));
  const gestes = phraseGestes(file.filter((x) => x.genre === "terminer").length);
  if (gestes) lignes.push(ligneEtat(gestes, { alerte: false, reessayer: enErreur ? null : () => fileEnvoi.vider({ sansAttendre: true }).catch(() => {}) }));
  if (!enErreur && j && !estPerimee(j) && donnees?.systeme?.taches !== "remy") {
    const src = j.sources || {};
    const phrase = src.motion !== "ok" && src.agenda !== "ok" ? null : phraseMotion(j.motion);
    if (phrase) lignes.push(ligneEtat(phrase, { alerte: ALERTES_MOTION.has(j.motion.etat), reessayer: REESSAI_MOTION.has(j.motion.etat) ? relireFrais : null }));
    for (const l of phrasesSources(j)) lignes.push(ligneEtat(l.texte, { reessayer: l.reessayer ? relireFrais : null }));
  }
  vider(zones.motion, lignes.length ? h("div", { class: "etat-lignes" }, lignes) : null);
}

// --- La journée : état de chaque élément selon l'heure ---
const etat = (e, m) => {
  // Une tâche explicitement commencée ou encore non faite qui déborde un peu son créneau reste mise en avant si rien d'autre n'est en cours.
  if (e.enCours && !e.fait) return "encours";
  return finEffective(e) <= m ? "passe" : e.debut <= m ? "encours" : "avenir";
};

function prochain(j, m) {
  if (!j) return { cas: "inconnu" };
  const src = j.sources || {};
  const enModeRemy = donnees?.systeme?.taches === "remy" || donnees?.systeme?.agendaSource === "remy";
  if (!enModeRemy && src.motion !== "ok" && src.agenda !== "ok") {
    if (src.motion === "erreur" || src.agenda === "erreur") return { cas: "enPanne" };
    return { cas: "aucuneSource" };
  }
  const items = j.items || [];
  const enCours = items.find((e) => etat(e, m) === "encours" && !e.fait);
  if (enCours) return { cas: "enCours", e: enCours };
  // Une tâche qui vient de dépasser son heure de fin sans être cochée (< 90 min) et sans bloc suivant démarré : dépassement explicite !
  const debordee = items.find((e) => e.type === "tache" && !e.fait && e.debut <= m && finEffective(e) <= m && m - finEffective(e) <= 90 * 60e3);
  const suivant = items.find((e) => etat(e, m) === "avenir");
  if (debordee && (!suivant || suivant.debut > m)) return { cas: "enCours", e: debordee, depassementMin: Math.max(1, Math.round((m - finEffective(debordee)) / 60e3)) };
  if (suivant) return { cas: "suivant", e: suivant };
  const aFaire = j.aFaire || [];
  if (aFaire.length) return { cas: "aFaire", t: aFaire[0], total: aFaire.length };
  return { cas: "rien", retards: j.retard?.total || 0 };
}

function journeeVue() {
  const j = sansCochees(donnees?.journee || null, cochees.ids());
  if (!j || !masquees.size) return j || null;
  const garder = (x) => !masquees.has(x.id);
  const retard = j.retard ? { ...j.retard, items: (j.retard.items || []).filter(garder) } : j.retard;
  if (retard) retard.total = Math.max(0, (j.retard.total ?? 0) - ((j.retard.items || []).length - retard.items.length));
  return { ...j, items: (j.items || []).filter(garder), aFaire: (j.aFaire || []).filter(garder), retard };
}

const pucesProjet = (p) => {
  const nom = typeof p === "object" ? p?.name || p?.nom : p;
  return nom ? h("span", { class: "puce" }, h("span", { class: "point", style: { background: couleurProjet(nom) } }), h("span", null, nom)) : null;
};

function badgeMorceauDe(e) {
  const chunks = e?.chunks;
  if (!Array.isArray(chunks) || chunks.length <= 1) {
    if (e?.chunkIndex != null && e?.chunksTotal > 1) return h("span", { class: "badge-morceau" }, `${e.chunkIndex + 1}/${e.chunksTotal}`);
    return null;
  }
  const idx = chunks.findIndex((c) => {
    const deb = new Date(c.scheduledStart || c.debut).getTime();
    return Math.abs(deb - e.debut) < 60e3;
  });
  return h("span", { class: "badge-morceau", title: `Découpée en ${chunks.length} morceaux` }, `${(idx >= 0 ? idx : 0) + 1}/${chunks.length}`);
}

function redessiner() {
  if (!racine?.isConnected) return;
  dessinerRepereCharge();
  dessinerBandeauxExecutifs();
  dessinerMaintenant();
  dessinerJournee();
  dessinerRetards();
  conseil?.dessiner();
}
function retirerLigne(id) {
  masquees.add(id);
  redessiner();
}
function remettreLigne(id) {
  masquees.delete(id);
  redessiner();
}
const gestesDe = (e) => ({
  apres, contexte: ctx, retirer: () => retirerLigne(e.id), remettre: () => remettreLigne(e.id),
  jour: journeeVue(), journee: journeeVue, systeme: donnees?.systeme || null, maj: redessiner,
  ouvrir: (x) => gerer(x, gestesDe(x)),
});
const sansSuite = (e) => ({ ...gestesDe(e), journee: null });
const sansCreneau = (t, retard) => ({ ...t, type: "sans-creneau", debut: null, retard });
const demanderARemy = (texte) => preparerQuestion(texte, ctx);

/** Construit le tiroir d'aperçu en direct pour +5 / +15 / +30 min dans la carte Maintenant. */
function zoneProlongationDirecte(e, j) {
  if (!e.duree && e.debut == null) return null;
  const dureeActuelle = e.duree ?? Math.max(15, Math.round((finEffective(e) - e.debut) / 60e3));
  const eAvecDuree = { ...e, duree: dureeActuelle };
  const zoneApercu = h("div", { class: "zone-sim-maintenant" });
  const options = [5, 15, 30];

  const afficherApercu = async (min, { defiler = true } = {}) => {
    if (choixSimMaintenant?.id === e.id && choixSimMaintenant?.minutes === min && defiler) {
      choixSimMaintenant = null;
      dessinerMaintenant();
      return;
    }
    choixSimMaintenant = { id: e.id, minutes: min };
    boutons.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i] === min)));
    vider(zoneApercu, h("div", { class: "apercu-simulation" }, squelette([0.7, 0.45])));
    if (defiler) {
      requestAnimationFrame(() => zoneApercu.scrollIntoView?.({ behavior: "smooth", block: "nearest" }));
    }
    const sim = await simulerPlan({ action: "prolonger", tacheId: e.id, minutes: min }, j, eAvecDuree);
    if (!zoneApercu.isConnected || choixSimMaintenant?.minutes !== min) return;
    const casseFerme = sim?.tientEcheancesFermes === false || (sim?.risquesNouveaux || []).length > 0;
    const dep = sim?.deplaces || [];
    vider(zoneApercu, h("div", { class: `apercu-simulation${casseFerme ? " risque-ferme" : ""}`, role: "region", "aria-label": `Aperçu +${min} min` },
      h("div", { class: "apercu-sim-tete" },
        h("strong", null, icone(casseFerme ? "alerte" : "eclair"), `Aperçu +${min} min → fin à ${heure(finEffective(eAvecDuree) + min * 60e3)}`),
        h("span", { class: `badge-plan ${casseFerme ? "casse" : "tient"}` }, casseFerme ? "Risque échéance" : "Échéances tenues ✓")),
      sim?.resume ? h("p", { class: "aide-carte" }, sim.resume) : null,
      dep.length ? h("ul", { class: "apercu-sim-deplaces" }, dep.slice(0, 4).map((d) => h("li", null,
        h("span", null, d.titre || d.nom || "Tâche suivante"),
        d.avantDebut ? h("span", { class: "avant" }, heure(new Date(d.avantDebut).getTime())) : null,
        d.apresDebut ? h("span", { class: "apres" }, `→ ${heure(new Date(d.apresDebut).getTime())}`) : null))) : null,
      h("div", { class: "rangee serree" },
        bouton(`Confirmer +${min} min`, { classe: casseFerme ? "signal petit" : "plein petit", icone: "coche", onclick: (ev) => occupe(ev.currentTarget, async () => {
          choixSimMaintenant = null;
          await prolonger(eAvecDuree, min, { apres });
        }) }),
        bouton("Annuler l'aperçu", { classe: "texte petit", onclick: () => { choixSimMaintenant = null; vider(zoneApercu); boutons.forEach((b) => b.setAttribute("aria-pressed", "false")); } }))));
    if (defiler) {
      requestAnimationFrame(() => zoneApercu.scrollIntoView?.({ behavior: "smooth", block: "nearest" }));
    }
  };

  const boutons = options.map((min) => h("button", {
    type: "button",
    "aria-pressed": String(choixSimMaintenant?.id === e.id && choixSimMaintenant?.minutes === min),
    title: `Simuler +${min} minutes avant de valider`,
    onclick: () => afficherApercu(min, { defiler: true }),
  }, `+${min}m`));

  if (choixSimMaintenant?.id === e.id) {
    setTimeout(() => afficherApercu(choixSimMaintenant.minutes, { defiler: false }), 0);
  }

  return [
    h("div", { class: "maintenant-actions-secondaires" },
      h("div", { class: "groupe-prolonger", role: "group", "aria-label": "Prolonger avec aperçu d'impact" },
        h("span", { class: "etiquette-prolonger" }, "Prolonger"),
        boutons),
      bouton("Premier domino · 5 min", { classe: "papier petit", icone: "domino", onclick: () => ouvrirFocus({ tache: eAvecDuree, mode: "domino5", apres, surTerminer: () => terminer(e, gestesDe(e)) }) }),
      bouton("Mode Focus", { classe: "papier petit", icone: "pleinEcran", onclick: () => ouvrirFocus({ tache: eAvecDuree, mode: "focus", apres, surTerminer: () => terminer(e, gestesDe(e)) }) }),
      bouton("Pas maintenant", { classe: "texte petit", icone: "fleche", onclick: (ev) => occupe(ev.currentTarget, () => pasMaintenant(e, { apres })) })),
    zoneApercu,
  ];
}

function dessinerMaintenant() {
  const m = Date.now();
  const j = journeeVue();
  const p = prochain(j, m);
  const depasseMin = p.depassementMin || (p.cas === "enCours" && p.e?.fin && m > finEffective(p.e) ? Math.max(1, Math.round((m - finEffective(p.e)) / 60e3)) : 0);
  const carte = h("section", { class: `carte maintenant${depasseMin > 0 ? " depassement" : ""}`, "aria-label": "Maintenant" });

  if (p.cas === "enCours" && p.e.type === "tache") {
    const e = p.e;
    const totalMin = e.duree ?? Math.max(1, Math.round((finEffective(e) - e.debut) / 60e3));
    const r = resteSur(e, m);
    const prog = depasseMin > 0 ? 1 : Math.min(1, Math.max(0, (m - e.debut) / Math.max(60e3, finEffective(e) - e.debut)));
    const dom = infoDomaine(e.horaire || e.categorieVie || e.projet);
    const metaPlan = metaEtatPlan(e.etatPlan, e.margeMin);
    const decalerBtn = bouton("Décaler", { classe: "papier", icone: "horloge", onclick: () => menuDecaler(e, decalerBtn) });

    ajouterA(carte,
      h("div", { class: "maintenant-badges" },
        dom ? h("span", { class: "puce-domaine", style: { "--domaine-couleur": dom.couleur, "--domaine-fond": dom.fond } }, icone(dom.icone), dom.court) : null,
        pucesProjet(e.projet),
        badgeMorceauDe(e),
        metaPlan ? h("span", { class: `badge-plan ${metaPlan.etat}` }, icone(metaPlan.icone), metaPlan.court) : null,
        h("span", { class: "droite" },
          depasseMin > 0
            ? h("span", { class: "badge-depassement" }, icone("alerte"), `Dépassement +${depasseMin} min`)
            : h("span", { class: "marque-en-cours" }, "MAINTENANT"))),
      h("h2", null, e.titre),
      e.pourquoi?.texte ? h("div", { class: "maintenant-pourquoi" }, icone("boussole"), h("span", null, h("strong", null, "Pourquoi maintenant : "), e.pourquoi.texte)) : null,
      e.bloquee ? h("p", { class: "marque-bloquee" }, icone("pause"), marqueBloquee(e.raison, e.bloqueePar, e.projetBloque)) : null,
      marqueDebloque(e.debloque) ? h("p", { class: "marque-debloque" }, icone("fleche"), marqueDebloque(e.debloque)) : null,
      depasseMin > 0
        ? h("div", { class: "reste depasse", "aria-label": `Créneau dépassé de ${depasseMin} minutes sur ${duree(totalMin)}` },
          h("span", { class: "gros" }, `+${depasseMin}`),
          h("span", { class: "unite" }, "min au-delà du créneau"),
          h("span", { class: "sur" }, `· prévu ${duree(totalMin)}`))
        : h("div", { class: "reste", "aria-label": `${r.texteReste} ${r.unite} sur ${duree(r.total)}` },
          h("span", { class: "gros" }, r.texteReste), h("span", { class: "unite" }, r.unite), h("span", { class: "sur" }, `· sur ${duree(r.total)}`)),
      h("div", { class: `barre-temps${depasseMin > 0 ? " depasse" : ""}`, role: "img", "aria-label": depasseMin > 0 ? `Créneau dépassé de ${depasseMin} min` : `Temps écoulé : ${Math.round(prog * 100)} % du créneau` },
        h("div", { class: "piste" }, h("div", { class: "rempli", style: { width: `${prog * 100}%`, background: couleurBloc(e) } })),
        h("div", { class: "curseur", style: { left: `${prog * 100}%` } })),
      h("div", { class: "heures-barre" }, h("span", null, heure(e.debut)), h("span", null, heure(finEffective(e)))),
      h("div", { class: "rangee gestes-maintenant" },
        bouton("Terminer", { classe: "plein extensible", icone: "coche", onclick: () => terminer(e, gestesDe(e)) }),
        decalerBtn,
        bouton("Gérer", { classe: "papier", icone: "curseurs", onclick: () => gerer(e, gestesDe(e)) })),
      zoneProlongationDirecte(e, j));
  } else if (p.cas === "enCours") {
    const e = p.e;
    ajouterA(carte,
      h("div", { class: "tete" }, h("span", { class: "puce" }, icone("cadenas"), "RDV fixe"), h("span", { class: "etat-mono" }, "EN CE MOMENT")),
      h("h2", null, e.titre),
      h("p", { class: "detail-maintenant" }, [`Jusqu'à ${heure(finEffective(e))}`, e.lieu].filter(Boolean).join(" · ")),
      h("div", { class: "rangee gestes-maintenant" },
        estActivite(e) ? bouton("Terminer", { classe: "plein", icone: "coche", onclick: () => terminer(e, gestesDe(e)) }) : null,
        estActivite(e) && sait("agenda-gestes-v1") ? bouton("+15", { classe: "papier", titre: "Prolonger de 15 minutes", etiquette: "Prolonger de 15 minutes", onclick: () => gerer(e, { ...gestesDe(e), prolonger: 15 }) }) : null,
        bouton("Gérer", { classe: "papier", icone: "curseurs", onclick: () => gerer(e, gestesDe(e)) }),
        bouton("En parler à Rémy", { classe: "papier", icone: "remy", onclick: () => demanderARemy(e.type === "rdv" ? BROUILLONS.rendezVous(e) : BROUILLONS.tache(e.titre)) })));
  } else if (p.cas === "suivant") {
    const e = p.e;
    const dom = infoDomaine(e.horaire || e.categorieVie || e.projet);
    const metaPlan = metaEtatPlan(e.etatPlan, e.margeMin);
    const decalerBtn = e.type === "tache" || estActivite(e) ? bouton("Décaler", { classe: "papier", icone: "horloge", onclick: () => menuDecaler(e, decalerBtn) }) : null;
    const peutCommencer = e.type === "tache" && (sait("taches-etat-v2") || sait("taches-remy-v1"));
    ajouterA(carte,
      h("div", { class: "maintenant-badges" },
        dom ? h("span", { class: "puce-domaine", style: { "--domaine-couleur": dom.couleur, "--domaine-fond": dom.fond } }, icone(dom.icone), dom.court) : null,
        pucesProjet(e.projet),
        badgeMorceauDe(e),
        metaPlan ? h("span", { class: `badge-plan ${metaPlan.etat}` }, icone(metaPlan.icone), metaPlan.court) : null,
        h("span", { class: "droite etat-mono" }, "PROCHAIN CRÉNEAU")),
      h("h2", null, e.titre),
      h("p", { class: "detail-maintenant mono" }, [heure(e.debut), relatifCourt(e.debut - m), e.duree ? duree(e.duree) : null, e.lieu].filter(Boolean).join(" · ")),
      e.pourquoi?.texte ? h("div", { class: "maintenant-pourquoi" }, icone("boussole"), h("span", null, e.pourquoi.texte)) : null,
      h("div", { class: "rangee gestes-maintenant" },
        peutCommencer ? bouton("Commencer", { classe: "plein", icone: "lecture", onclick: (ev) => occupe(ev.currentTarget, () => commencer(e, { apres })) }) : null,
        e.type === "tache" ? bouton("Terminer", { classe: peutCommencer ? "papier" : "plein", icone: "coche", onclick: () => terminer(e, gestesDe(e)) }) : null,
        e.type === "tache" ? bouton("Domino 5 min", { classe: "papier", icone: "domino", onclick: () => ouvrirFocus({ tache: e, mode: "domino5", apres, surTerminer: () => terminer(e, gestesDe(e)) }) }) : null,
        decalerBtn,
        bouton("Gérer", { classe: "papier", icone: "curseurs", onclick: () => gerer(e, gestesDe(e)) })));
  } else if (p.cas === "aFaire") {
    const t = sansCreneau(p.t, false);
    const decalerBtn = bouton("Décaler", { classe: "papier", icone: "horloge", onclick: () => menuDecaler(t, decalerBtn) });
    ajouterA(carte,
      h("div", { class: "tete" }, pucesProjet(t.projet), h("span", { class: "etat-mono" }, "À FAIRE AUJOURD'HUI")),
      h("h2", null, t.titre),
      t.pourquoi?.texte ? h("div", { class: "maintenant-pourquoi" }, icone("boussole"), h("span", null, t.pourquoi.texte)) : null,
      p.total > 1 ? h("p", { class: "detail-maintenant" }, `et ${p.total - 1} autre${p.total > 2 ? "s" : ""} tâche${p.total > 2 ? "s" : ""} aujourd'hui`) : null,
      h("div", { class: "rangee gestes-maintenant" },
        bouton("Terminer", { classe: "plein", icone: "coche", onclick: () => terminer(t, gestesDe(t)) }),
        bouton("Premier domino · 5 min", { classe: "papier", icone: "domino", onclick: () => ouvrirFocus({ tache: t, mode: "domino5", apres, surTerminer: () => terminer(t, gestesDe(t)) }) }),
        sait("taches-etat-v2") ? bouton("Commencer", { classe: "papier", icone: "lecture", onclick: (ev) => occupe(ev.currentTarget, () => commencer(t, { apres })) }) : null,
        decalerBtn,
        bouton("Gérer", { classe: "papier", icone: "curseurs", onclick: () => gerer(t, gestesDe(t)) })));
  } else if (p.cas === "rien") {
    ajouterA(carte,
      h("h2", { class: "titre-section" }, "Attention libre"),
      h("h2", null, "Plus rien de prévu aujourd'hui"),
      h("p", { class: "detail-maintenant" }, "Profite de ce temps libre (musique, proches, repos) — ou prépare calmement demain dans le Studio."),
      p.retards ? h("p", { class: "risque", style: { marginTop: "8px" } }, icone("alerte"), p.retards > 1 ? `${p.retards} tâches en retard` : "Une tâche en retard") : null,
      h("div", { class: "rangee gestes-maintenant" },
        bouton("Ouvrir le Studio", { classe: "papier", icone: "studio", onclick: () => ctx.aller("plan") }),
        p.retards ? bouton("Par quoi je commence ?", { classe: "papier", icone: "remy", onclick: () => demanderARemy(BROUILLONS.retards) }) : null));
  } else if (p.cas === "aucuneSource") {
    ajouterA(carte,
      h("h2", { class: "titre-section" }, "Ta journée"),
      h("h2", null, "Configure tes tâches et ton agenda dans Rémy"),
      h("p", { class: "detail-maintenant" }, "Active le planificateur natif de Rémy ou reprends tes tâches Motion / Google Calendar en lecture seule."),
      h("div", { class: "rangee gestes-maintenant" },
        bouton("Configurer mes tâches & agenda", { classe: "plein", icone: "reglages", onclick: () => ctx.aller("reglages/taches-agenda") }),
        bouton("Noter une tâche", { classe: "papier", icone: "plus", onclick: () => ctx.noter() })));
  } else if (p.cas === "enPanne") {
    ajouterA(carte, h("h2", { class: "titre-section" }, "Ta journée"), h("h2", null, "Impossible de lire ta journée pour l'instant"),
      h("p", { class: "detail-maintenant" }, raisonPanne(j)),
      h("div", { class: "rangee gestes-maintenant" }, bouton("Réessayer", { classe: "papier", icone: "rafraichir", onclick: (ev) => occupe(ev.currentTarget, () => charger({ frais: true })) })));
  } else {
    ajouterA(carte, squelette([0.3, 0.8, 0.5], true));
  }
  vider(zones.maintenant, carte);
}

function raisonPanne(j) {
  const r = j?.motion?.raison;
  return r ? `Motion : ${r}` : "Motion et ton agenda ne répondent pas. Réessaie dans un instant.";
}
const relatifCourt = (ms) => {
  const min = Math.round(ms / 60e3);
  return min < 60 ? `dans ${min} min` : `dans ${duree(min)}`;
};

function menuDecaler(e, ancre) {
  const choix = e.type === "rdv" ? choixActivite(e) : choixTache(e.echeance ?? null);
  const existant = document.querySelector(".menu-decaler");
  if (existant) {
    existant.remove();
    if (existant.dataset.id === e.id) return;
  }
  const menu = h("div", { class: "menu-decaler rangee serree", dataset: { id: e.id }, role: "group", "aria-label": "Décaler", style: { marginTop: "10px" } },
    choix.map((c) => h("button", { type: "button", class: "puce", onclick: (ev) => occupe(ev.currentTarget, async () => { await decaler(e, c.date, { apres }); menu.remove(); }) }, c.libelle)),
    h("button", { type: "button", class: "puce", onclick: () => { menu.remove(); gerer(e, gestesDe(e)); } }, "Autre…"));
  ancre.closest(".gestes-maintenant").after(menu);
  menu.querySelector("button")?.focus();
}

// --- Frise horaire proportionnelle du jour en direct (colonne droite sur grand écran) ---
function dessinerJournee() {
  const j = journeeVue();
  if (!j) return vider(zones.journee);
  const m = Date.now();
  const items = (j.items || []).filter((e) => e.debut != null);
  const carte = h("section", { class: "carte journee-echelle", "aria-label": "La journée", oncontextmenu: (ev) => {
    if (ev.target.closest?.("input, textarea")) return;
    ev.preventDefault();
    ctx.aller("plan");
  } });
  const enModeRemy = donnees?.systeme?.taches === "remy";
  ajouterA(carte, h("h2", { class: "titre-section" }, "Frise du jour", items.length ? h("span", { class: "compte" }, String(items.length)) : null,
    h("span", { class: "fin" },
      !enModeRemy && j.motion?.luA ? h("span", { class: "lu" }, `lu ${heure(j.motion.luA)}`) : null,
      bouton("Studio", { classe: "papier petit", icone: "studio", etiquette: "Ouvrir dans le Studio Planification", onclick: () => ctx.aller("plan") }),
      bouton("7 j", { classe: "texte petit", icone: "frise", etiquette: "À l'échelle : aujourd'hui, demain et les 7 jours", onclick: () => semaine?.ouvrir("aujourdhui") }))));

  if (j.toute?.length) ajouterA(carte, h("p", { class: "toute-journee" }, "Toute la journée : " + j.toute.map((t) => t.titre).join(" · ")));
  if (!items.length) {
    ajouterA(carte, vide("Journée dégagée", "Aucun créneau planifié à heure fixe aujourd'hui.", bouton("Planifier dans le Studio", { classe: "papier petit", icone: "studio", onclick: () => ctx.aller("plan") })));
    return vider(zones.journee, carte, lienOrganiser());
  }

  const debutJ = new Date(); debutJ.setHours(0, 0, 0, 0);
  const finJMs = debutJ.getTime() + 24 * 3600e3;
  // Si une tâche est découpée en plusieurs `chunks` autour d'un RDV, déplier chaque morceau du jour à ses vraies heures !
  const itemsEclates = items.flatMap((e) => {
    if (e.type === "rdv" || !Array.isArray(e.chunks) || e.chunks.length <= 1) return [e];
    const morceauxValides = e.chunks
      .map((c, idx) => {
        const deb = typeof c?.debut === "number" ? c.debut : Date.parse(c?.scheduledStart || "");
        const fi = typeof c?.fin === "number" ? c.fin : Date.parse(c?.scheduledEnd || "");
        return Number.isFinite(deb) && Number.isFinite(fi) && fi > deb ? { debut: deb, fin: fi, index: idx } : null;
      })
      .filter(Boolean);
    const duJour = morceauxValides.filter((c) => c.debut < finJMs && c.fin > debutJ.getTime());
    if (!duJour.length) return [e];
    return duJour.map((c) => ({
      ...e,
      debut: c.debut,
      fin: c.fin,
      chunkIndex: c.index,
      chunksTotal: morceauxValides.length,
    }));
  });
  const minDe = (ms) => (ms - debutJ.getTime()) / 60e3;
  const h0Jour = Math.max(0, Math.min(8 * 60, Math.floor(Math.min(...itemsEclates.map((e) => minDe(e.debut))) / 60) * 60));
  const h1Jour = Math.min(24 * 60, Math.max(20 * 60, Math.ceil(Math.max(...itemsEclates.map((e) => minDe(finEffective(e)))) / 60) * 60));
  const mn0 = minDe(m);
  const h0Fen = Math.max(0, Math.floor((mn0 - 60) / 60) * 60);
  const h1Fen = Math.min(24 * 60, Math.ceil((mn0 + 7 * 60) / 60) * 60);
  const borne = !journeeEntiere && (h0Fen > h0Jour || h1Fen < h1Jour);
  const h0 = borne ? Math.max(h0Fen, Math.min(h0Jour, h1Fen - 60)) : h0Jour;
  const h1 = borne ? Math.min(h1Fen, h1Jour) : h1Jour;
  const avant = itemsEclates.filter((e) => minDe(finEffective(e)) <= h0).length;
  const apresFen = itemsEclates.filter((e) => minDe(e.debut) >= h1).length;
  const visibles = itemsEclates.filter((e) => minDe(finEffective(e)) > h0 && minDe(e.debut) < h1);
  const basculeJournee = (borne || journeeEntiere) && (avant || apresFen || journeeEntiere)
    ? bouton(journeeEntiere ? "Autour de maintenant" : `Toute la journée${avant + apresFen ? ` (${[avant ? `${avant} plus tôt` : null, apresFen ? `${apresFen} plus tard` : null].filter(Boolean).join(", ")})` : ""}`,
      { classe: "texte petit", icone: journeeEntiere ? "compresser" : "bas", onclick: () => { journeeEntiere = !journeeEntiere; dessinerJournee(); } })
    : null;
  if (!visibles.length) {
    ajouterA(carte, vide(null, mn0 >= h1Jour ? "Plus rien à heure fixe aujourd'hui." : "Rien à heure fixe dans les prochaines heures."), basculeJournee ? h("div", { class: "rangee" }, basculeJournee) : null);
    return vider(zones.journee, carte, lienOrganiser());
  }

  const PX = 1.6;
  const echelle = h("div", { class: "echelle", style: { height: `${(h1 - h0) * PX}px` } });
  for (let t = h0; t <= h1; t += 60) {
    const y = (t - h0) * PX;
    ajouterA(echelle, h("div", { class: "trait-heure", style: { top: `${y}px` } }), h("span", { class: "heure-repere", style: { top: `${y}px` } }, `${String(t / 60).padStart(2, "0")}:00`));
  }

  const tries = [...visibles].sort((a, b) => a.debut - b.debut);

  // Créneaux libres significatifs (>= 30 min) visibles entre les blocs à venir !
  let curseurLibre = Math.max(h0, Math.ceil(mn0 / 15) * 15);
  for (const e of tries) {
    const debMin = Math.max(h0, minDe(e.debut));
    const finMin = Math.min(h1, minDe(finEffective(e)));
    if (debMin - curseurLibre >= 30 && curseurLibre < h1) {
      const dureeLibre = Math.round(debMin - curseurLibre);
      const topL = (curseurLibre - h0) * PX + 2;
      const hautL = Math.max(26, (debMin - curseurLibre) * PX - 4);
      const hDebTxt = `${String(Math.floor(curseurLibre / 60)).padStart(2, "0")}:${String(Math.round(curseurLibre % 60)).padStart(2, "0")}`;
      ajouterA(echelle, h("button", {
        type: "button",
        class: "creneau-libre",
        style: { top: `${topL}px`, height: `${hautL}px` },
        title: `Créneau libre (${duree(dureeLibre)}) — cliquer pour noter ou planifier`,
        onclick: () => ctx.noter(`à ${hDebTxt} `),
      }, h("span", null, `${duree(dureeLibre)} libre`), h("span", null, "+")));
    }
    curseurLibre = Math.max(curseurLibre, finMin);
  }

  const places = new Map();
  let groupe = [];
  let finGroupe = -Infinity;
  const clore = () => {
    const n = Math.max(1, ...groupe.map((g) => g.col + 1));
    for (const g of groupe) places.set(g.e, { col: g.col, n });
    groupe = [];
  };
  let couloirs = [];
  for (const e of tries) {
    if (e.debut >= finGroupe) {
      clore();
      couloirs = [];
    }
    let col = couloirs.findIndex((f) => f <= e.debut);
    if (col < 0) {
      couloirs.push(finEffective(e));
      col = couloirs.length - 1;
    } else couloirs[col] = finEffective(e);
    groupe.push({ e, col });
    finGroupe = Math.max(finGroupe, finEffective(e));
  }
  clore();

  for (const e of tries) {
    const debutVu = Math.max(minDe(e.debut), h0);
    const finVue = Math.min(minDe(finEffective(e)), h1);
    const top = Math.round((debutVu - h0) * PX);
    const bas = Math.max(top + 10, Math.round((finVue - h0) * PX));
    const haut = Math.max(8, bas - top - 2);
    const { col, n } = places.get(e);
    ajouterA(echelle, blocFrise(e, { m, top, haut, col, n }));
  }
  const mn = minDe(m);
  if (mn >= h0 && mn <= h1) ajouterA(echelle, h("div", { class: "maintenant-trait", style: { top: `${(mn - h0) * PX}px` }, title: `Maintenant · ${heure(m)}` }));
  ajouterA(carte, echelle, basculeJournee ? h("div", { class: "rangee bascule-journee" }, basculeJournee) : null);
  vider(zones.journee, carte, lienOrganiser());
}

function blocFrise(e, { m, top, haut, col, n }) {
  const st = etat(e, m);
  const rdv = e.type === "rdv";
  const epingle = Boolean(e.epingle);
  const metaPlan = metaEtatPlan(e.etatPlan, e.margeMin);
  const morceau = badgeMorceauDe(e);
  const detail = [`${heure(e.debut)} – ${heure(finEffective(e))}`, detailLigne(e, m, nomsEtiquettes(e.etiquettes))].filter(Boolean).join(" · ");
  const marques = [
    e.retard && st !== "passe" ? "En retard" : null,
    e.bloquee ? marqueBloquee(e.raison, e.bloqueePar, e.projetBloque) : null,
    marqueDebloque(e.debloque),
  ].filter(Boolean);
  let caseB = null;
  if (!rdv) {
    caseB = h("button", { type: "button", class: "case", role: "checkbox", "aria-checked": "false", "aria-label": `Terminer « ${e.titre} »`, title: "Terminer", onclick: (ev) => { ev.stopPropagation(); terminer(e, st === "encours" ? gestesDe(e) : sansSuite(e)); } });
  } else if (estActivite(e) && sait("taches-etat-v2")) {
    caseB = h("button", { type: "button", class: "case", role: "checkbox", "aria-checked": String(Boolean(e.fait)), "aria-label": e.fait ? `« ${e.titre} » : faite` : `Marquer « ${e.titre} » comme faite`, title: e.fait ? "Pas encore terminée" : "Terminer", onclick: (ev) => { ev.stopPropagation(); marquerFaite(e, !e.fait, { maj: redessiner }); } });
  }

  const compact = haut < 34;
  const classes = [
    "bloc",
    rdv ? "rdv" : "tache",
    st,
    epingle ? "epingle" : "",
    metaPlan ? `etat-${metaPlan.etat}` : "",
    haut < 50 ? "court" : "",
    compact ? "bloc-compact" : "",
    e.fait ? "faite" : "",
    caseB ? "avec-case" : "",
  ].filter(Boolean).join(" ");

  return h("div", {
    class: classes,
    style: {
      top: `${top}px`,
      height: `${haut}px`,
      left: `calc(8px + (100% - 8px) * ${col / n})`,
      width: `calc((100% - 8px) / ${n} - 4px)`,
      "--couleur": rdv ? "var(--encre)" : couleurBloc(e),
    },
  },
  h("button", { type: "button", class: "bloc-ouvrir", title: [e.titre, detail, e.pourquoi?.texte, ...marques].filter(Boolean).join(" · "), onclick: () => gerer(e, gestesDe(e)) },
    h("span", { class: "t" },
      rdv ? icone("cadenas") : epingle ? icone("epingle") : null,
      h("span", { class: "tt" }, e.titre),
      morceau,
      metaPlan && metaPlan.etat !== "tient" ? h("span", { class: `badge-plan ${metaPlan.etat}` }, metaPlan.court) : null),
    !compact ? h("span", { class: "h" }, detail, metaPlan?.etat === "tient" ? " · ✓" : "") : h("span", { class: "h h-compact" }, heure(e.debut)),
    e.pourquoi?.texte && haut >= 68 ? h("span", { class: "pourquoi-court" }, e.pourquoi.texte) : null,
    marques.length && haut >= 84 ? h("span", { class: "marques" }, e.bloquee ? icone("pause") : icone("alerte"), marques.join(" · ")) : null),
  caseB);
}

function lienOrganiser() {
  return h("div", { class: "rangee organiser" },
    bouton("Organiser ma journée avec Rémy", { classe: "texte petit", icone: "remy", onclick: () => {
      local.ecrire("remy-envoi", { texte: BROUILLONS.journee, a: Date.now(), titre: titreFilJournee() });
      ctx.aller("remy/nouvelle");
    } }),
    bouton("Studio Semaine", { classe: "texte petit", icone: "studio", onclick: () => ctx.aller("plan/semaine") }));
}

// --- À faire aujourd'hui (sans créneau) et en retard ---
function ligneTache(t, { retard = false } = {}) {
  const e = sansCreneau(t, retard);
  const caseBtn = h("button", { type: "button", class: "case", role: "checkbox", "aria-checked": "false", "aria-label": `Terminer « ${t.titre} »`, onclick: () => terminer(e, sansSuite(e)) });
  const detail = detailTache(t, { enRetard: retard, noms: nomsEtiquettes(t.etiquettes) });
  return h("li", { class: "ligne ligne-tache", style: { "--couleur": couleurBloc(t) } },
    caseBtn,
    h("span", { class: "projet-trait" }),
    h("div", { class: "corps cliquable", role: "button", tabindex: "0", onclick: () => gerer(e, gestesDe(e)), onkeydown: (ev) => { if (ev.key === "Enter") gerer(e, gestesDe(e)); } },
      h("div", { class: "titre-ligne" }, t.titre),
      detail ? h("div", { class: `meta${retard ? " risque-texte" : ""}` }, retard ? icone("alerte") : null, h("span", null, detail)) : null,
      t.pourquoi?.texte ? h("div", { class: "aide" }, t.pourquoi.texte) : null,
      t.bloquee ? h("div", { class: "marque-bloquee" }, icone("pause"), marqueBloquee(t.raison, t.bloqueePar, t.projetBloque)) : null,
      t.menaceBlocage ? h("div", { class: "marque-bloquee risque-texte" }, icone("alerte"), t.menaceBlocage) : null,
      marqueDebloque(t.debloque) ? h("div", { class: "marque-debloque" }, icone("fleche"), marqueDebloque(t.debloque)) : null),
    bouton("", { classe: "texte", icone: "curseurs", etiquette: `Gérer « ${t.titre} »`, onclick: () => gerer(e, gestesDe(e)) }));
}

function ligneCochee(c) {
  const annuler = () => bouton("Annuler", { classe: "texte petit", etiquette: `Annuler la coche de « ${c.titre} »`, onclick: () => renoncerCochee(c.id, { apres }) });
  const etatC = (texte) => h("span", { class: "etat-cochee" }, texte);
  const tourne = () => h("span", { class: "cochee-tourne", role: "status", "aria-label": `« ${c.titre} » : en cours…` });
  let fin = null;
  if (c.envoi === "delai") fin = annuler();
  else if (c.enCours) fin = c.defaire ? [etatC("sera rouverte"), tourne()] : tourne();
  else if (c.defaire) fin = etatC("sera rouverte");
  else if (c.envoi === "attente" || c.envoi === "tentee") fin = [etatC("pas encore envoyée"), annuler()];
  else if (c.ledgerId) fin = annuler();
  return h("li", { class: "ligne faite cochee" }, h("div", { class: "corps" }, h("div", { class: "titre-ligne" }, c.titre)), fin);
}

function dessinerRetards() {
  const j = journeeVue();
  if (!j) return vider(zones.retards);
  const aFaire = j.aFaire || [];
  const retards = j.retard?.items || [];
  const blocs = [];
  if (aFaire.length) blocs.push(h("section", { class: "carte" }, h("h2", { class: "titre-section" }, "À faire aujourd'hui", h("span", { class: "compte" }, String(aFaire.length)), h("span", { class: "fin aide" }, "sans créneau")), h("ul", { class: "liste" }, aFaire.map((t) => ligneTache(t)))));
  if (retards.length || j.retard?.total > 0) {
    const autres = plusEnRetard(j.retard);
    blocs.push(h("section", { class: "carte" }, h("h2", { class: "titre-section", style: { color: "var(--danger)" } }, "En retard", h("span", { class: "compte" }, String(j.retard.total ?? retards.length))),
      h("ul", { class: "liste" }, retards.map((t) => ligneTache(t, { retard: true }))),
      autres ? h("p", { class: "aide plus-en-retard" }, autres) : null));
  }
  const faites = cochees.liste();
  if (faites.length) blocs.push(h("section", { class: "carte", "aria-label": "Cochées tout à l'heure" }, h("h2", { class: "titre-section" }, "Cochées tout à l'heure"), h("ul", { class: "liste" }, faites.map(ligneCochee))));
  vider(zones.retards, blocs);
}

function ligneMenacee(t) {
  return h("li", { class: "sujet menacee" },
    h("span", { class: "risque", style: { marginTop: "3px" } }, icone("alerte")),
    h("div", { class: "corps" },
      h("div", { class: "titre-ligne" }, t.titre),
      h("p", { class: "phrase" }, t.phrase),
      t.action ? h("div", { class: "rangee serree", style: { marginTop: "6px" } },
        t.action.type === "repousser" && t.action.echeance
          ? bouton(t.action.libelle, { classe: "papier petit", onclick: (ev) => occupe(ev.currentTarget, () => decaler({ type: "tache", id: t.id, titre: t.titre }, new Date(t.action.echeance), { apres })) })
          : bouton(t.action.libelle || "En parler à Rémy", { classe: "papier petit", icone: "remy", onclick: () => demanderARemy(BROUILLONS.menacee(t)) }),
        sait("plan-studio-v1") ? bouton("Soulager", { classe: "texte petit", icone: "soulager", onclick: () => import("./studio.js").then((m) => m.ouvrirSoulager({ apres: () => charger({ discret: true }), contexte: ctx })) }) : null) : null));
}

function dessinerMenacees() {
  const faites = cochees.ids();
  const liste = (donnees?.menacees || []).filter((t) => !masquees.has(t.id) && !faites.has(t.id));
  if (!liste.length) return vider(zones.menacees);
  const montrees = menaceesTout ? liste : liste.slice(0, 1);
  vider(zones.menacees, h("section", { class: "carte", "aria-label": "Menacées" },
    h("h2", { class: "titre-section", style: { color: "var(--danger)" } }, liste.length > 1 ? "Échéances menacées" : "Échéance menacée", h("span", { class: "compte" }, String(liste.length))),
    h("ul", { class: "liste" }, montrees.map(ligneMenacee)),
    liste.length > 1 ? bouton(menaceesTout ? "Seulement la première" : `Voir tout (${liste.length})`, { classe: "texte petit", onclick: () => { menaceesTout = !menaceesTout; dessinerMenacees(); } }) : null));
}

function dessinerConnaissance() {
  const c = carteConnaissance(donnees?.setup);
  if (!c) return vider(zones.connaissance);
  vider(zones.connaissance, h("section", { class: "carte connaissance", "aria-label": "Faire connaissance" },
    h("h2", { class: "titre-section" }, "Faire connaissance"),
    h("p", { class: "aide-carte" }, c.texte),
    h("p", { class: "carte-titre", style: { marginTop: "10px" } }, c.titre),
    c.detail ? h("p", { class: "aide", style: { marginTop: "4px" } }, c.detail) : null,
    h("div", { class: "rangee", style: { marginTop: "12px" } }, bouton(c.libelle, { classe: "papier", onclick: (ev) => lancerEtape(c.session, ev.currentTarget) }))));
}

async function lancerEtape(s, btn) {
  const lib = btn?.querySelector(".lib");
  const avant = lib?.textContent;
  if (lib) lib.textContent = "Ouverture…";
  await occupe(btn, async () => {
    try {
      const setup = donnees?.setup || {};
      const etats = { ...(setup.etats || {}) };
      const convs = { ...(setup.convs || {}) };
      if (convs[s.id]) {
        const existante = await api(`/api/conversations/${seg(convs[s.id])}`).catch((err) => {
          if (err?.statut === 404) return null;
          throw err;
        });
        if (existante?.messages?.length) return ctx.aller(`remy/${seg(convs[s.id])}`);
      }
      const conv = await ecrire("/api/conversations", { session: s.id });
      const neuve = !conv?.messages?.length;
      convs[s.id] = conv.id;
      if (neuve && etats[s.id] !== "faite") etats[s.id] = "en_cours";
      if (donnees) donnees.setup = { ...setup, etats, convs };
      try {
        await api("/api/setup", { methode: "PUT", corps: { etats, convs, vuA: setup.updatedAt } });
      } catch (err) {
        if (err?.nature !== "auth") dire("Étape ouverte, mais son suivi n'a pas pu être enregistré.", { genre: "erreur" });
      }
      if (neuve && s.prompt) local.ecrire("remy-envoi", { texte: s.prompt, a: Date.now(), conv: conv.id });
      ctx.aller(`remy/${seg(conv.id)}`);
    } catch (err) {
      direErreur(err, () => lancerEtape(s, btn), "L'étape n'a pas pu s'ouvrir");
    }
  });
  if (lib && btn.isConnected) lib.textContent = avant;
}

function dessinerConseil() {
  conseil?.maj({ dashboard: donnees });
}
