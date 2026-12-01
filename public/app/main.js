// Démarrage du site : session, charpente (rail à gauche, onglets en bas sous
// 720 px), routeur `#/…`, raccourcis clavier (N, /, Ctrl+K, Ctrl+1…5, ?),
// bandeau « tour injoignable », pont vers l'app Windows, file d'envoi, signe
// de vie au premier plan, nouveautés au lancement, compteurs d'usage.
import { api, evenements, chargerVersion, versionTour, sait, sonder, tourJoignable } from "./api.js";
import { h, vider, icone, bouton, dire, feuille, fermerFeuilles, fermerFeuillesNavigation, kbd, ctrl, squelette, appliquerTheme, themeChoisi, occupe, annulerDerniereAction, avecTransitionVue } from "./ui.js";
import * as bureau from "./bureau.js";
import * as fileEnvoi from "./file-envoi.js";
import { suivreFileCochees } from "./vues/gerer.js";
import * as noter from "./vues/noter.js";
import * as palette from "./palette.js";
import * as heures from "./vues/heures.js";
import * as usage from "./usage.js";

const MODULE_NON_LUS = "./non-lus.js";
const params = new URLSearchParams(location.search);
export const modeNoter = params.get("fenetre") === "noter";

// --- Les vues ---
export const VUES = [
  { id: "aujourdhui", titre: "Aujourd'hui", icone: "aujourdhui", charger: () => import("./vues/aujourdhui.js") },
  { id: "plan", titre: "Studio", icone: "studio", charger: () => import("./vues/studio.js") },
  { id: "remy", titre: "Rémy", icone: "remy", charger: () => import("./vues/remy.js"), plein: true },
  { id: "projets", titre: "Projets", icone: "projets", charger: () => import("./vues/projets.js") },
  { id: "conversations", titre: "Conversations", icone: "conversations", charger: () => import("./vues/conversations-externes.js"), si: () => sait("conversations-externes-v1") },
  { id: "reglages", titre: "Réglages", icone: "reglages", charger: () => import("./vues/reglages.js") },
];
const vuesVisibles = () => VUES.filter((v) => !v.si || v.si());

let racine;
let contenu;
let zoneVue;
let bandeauReseau;
let vueCourante = null; // { def, module, el, cle }
let routeCourante = null;

/** Va à une route (« aujourdhui », « remy/c1 », « reglages/ordinateur »). */
export function aller(route) {
  const cible = `#/${String(route).replace(/^#?\/?/, "")}`;
  if (location.hash === cible) afficher();
  else location.hash = cible;
}
export const route = () => routeCourante;

function lireRoute() {
  const brut = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  const [id, ...reste] = brut.split("/").filter(Boolean);
  const def = vuesVisibles().find((v) => v.id === id) || VUES[0];
  return { def, args: def.id === id ? reste : [], brut };
}

async function afficher() {
  const { def, args, brut } = lireRoute();
  // Des changements pas encore enregistrés (Réglages) : la vue demande avant qu'on la quitte.
  if (vueCourante && vueCourante.def.id !== def.id && vueCourante.module?.peutQuitter && !(await vueCourante.module.peutQuitter())) {
    history.replaceState(null, "", `#/${routeCourante ?? vueCourante.def.id}`);
    majNavigation(vueCourante.def.id);
    return;
  }
  routeCourante = brut;
  majNavigation(def.id);
  // Même vue, autre argument (une autre conversation, un autre réglage) : la vue suit.
  if (vueCourante?.def.id === def.id && vueCourante.module?.suivre) {
    // Refusé (Annuler devant des changements pas enregistrés) : la vue a remis
    // son adresse, la route mémorisée la reprend (sinon un Annuler suivant
    // ramènerait à la section refusée, et un clic sur elle resterait muet).
    Promise.resolve(vueCourante.module.suivre(args)).then((suivie) => {
      if (suivie === false) routeCourante = lireRoute().brut;
    }, (err) => console.error(err));
    return;
  }
  if (vueCourante) {
    fermerFeuillesNavigation();
    vueCourante.module?.demonter?.();
  }
  // Ce que tu utilises vraiment : une vue ouverte (sans rien de ce qu'elle montre).
  if (["aujourdhui", "plan", "remy", "projets"].includes(def.id)) usage.noter(def.id);
  const el = h("main", { class: def.plein ? "zone-pleine" : "ecran", id: "contenu-principal", tabindex: "-1" });
  vider(zoneVue, el);
  if (!def.plein) el.append(h("div", { class: "carte" }, squelette([0.4, 0.9, 0.7, 0.8], true)));
  document.title = `${def.titre} · Rémy`;
  const cle = Symbol(def.id);
  vueCourante = { def, el, cle, module: null };
  let module;
  try {
    module = (await def.charger()).default;
  } catch (err) {
    console.error(err);
    if (vueCourante?.cle !== cle) return;
    vider(el, h("div", { class: "carte" }, h("p", null, "Cette vue n'a pas pu se charger. Recharge la page (Ctrl+R) ; si ça continue, la tour n'est peut-être pas à jour.")));
    return;
  }
  if (vueCourante?.cle !== cle) return;
  vueCourante.module = module;
  try {
    await avecTransitionVue(async () => {
      vider(el);
      await module.monter(el, args, contexte);
    });
  } catch (err) {
    console.error(err);
    if (vueCourante?.cle === cle) dire(`Cette vue a rencontré une erreur : ${err.message}`, { genre: "erreur", action: { libelle: "Recharger", faire: () => location.reload() } });
  }
}

/** Ce que les vues reçoivent. */
export const contexte = {
  aller,
  noter: (texte) => ouvrirNoter(texte),
  majCompteurs: () => majCompteurs(),
};

// --- Charpente ---
function lienRail(v, i) {
  return h("a", { class: "rail-lien", href: `#/${v.id}`, dataset: { vue: v.id }, title: `${v.titre} (${ctrl}+${i + 1})` },
    icone(v.icone), h("span", { class: "lib" }, v.titre), h("span", { class: "kbd kbd-raccourci" }, `${ctrl} ${i + 1}`));
}

function construire() {
  racine = document.getElementById("app");
  const visibles = vuesVisibles();
  const rail = h("aside", { class: "rail", "aria-label": "Navigation" },
    h("a", { class: "marque", href: "#/aujourdhui", "aria-label": "Rémy, aujourd'hui" },
      h("span", { class: "marque-r", "aria-hidden": "true" }, "R"), h("span", { class: "marque-mot" }, "RÉMY")),
    bouton("Noter", { classe: "plein large rail-noter", icone: "plus", kbd: "N", titre: "Noter quelque chose (N)", onclick: () => ouvrirNoter() }),
    h("nav", null, visibles.map((v, i) => lienRail(v, i))),
    h("div", { class: "rail-pied" },
      h("button", { class: "rail-recherche", type: "button", onclick: () => ouvrirPalette(), title: `Palette de commandes (${ctrl}+K)` },
        icone("recherche"), h("span", { class: "lib" }, "Chercher…"), h("span", { class: "kbd" }, `${ctrl} K`)),
      // L'état de la tour mène à ce qui attend d'être envoyé (Réglages › Envoi en attente).
      h("button", { class: "etat-tour", id: "etat-tour", type: "button", title: "Envoi en attente", "aria-label": libelleEtatTour("Tour en ligne"), onclick: () => aller("reglages/file") },
        h("span", { class: "point" }), h("span", { class: "lib", id: "etat-tour-texte" }, "Tour en ligne"))));
  const onglets = h("nav", { class: "onglets", "aria-label": "Onglets" },
    ["aujourdhui", "plan", "+", "remy", "projets", "reglages"].map((id) => {
      if (id === "+") return h("button", { class: "onglet plus", type: "button", "aria-label": "Noter", onclick: () => ouvrirNoter() }, h("span", { class: "rond" }, icone("plus")));
      const v = VUES.find((x) => x.id === id);
      return h("a", { class: "onglet", href: `#/${v.id}`, dataset: { vue: v.id } }, icone(v.icone), h("span", null, v.titre));
    }));
  bandeauReseau = h("div", { class: "bandeau-reseau", hidden: true, role: "alert" });
  zoneVue = h("div", { class: "zone-vue" });
  contenu = h("div", { class: "contenu" }, bandeauReseau, zoneVue);
  vider(racine, h("a", { class: "lien-evitement", href: "#contenu-principal" }, "Aller au contenu"), rail, contenu, onglets);
  racine.className = "app";
}

function majNavigation(id) {
  for (const a of document.querySelectorAll("[data-vue]")) {
    if (a.dataset.vue === id) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

/** Les compteurs du rail (captures en attente…). */
export function majCompteurs() {
  const n = fileEnvoi.compte();
  if (tourJoignable()) direEtatTour(n ? `${n} en attente d'envoi` : "Tour en ligne");
}
const libelleEtatTour = (texte) => `${texte}. Voir l'envoi en attente`;
/** Le texte de l'état de la tour, et ce que le bouton dit à un lecteur d'écran. */
function direEtatTour(texte) {
  const t = document.getElementById("etat-tour-texte");
  if (t) t.textContent = texte;
  document.getElementById("etat-tour")?.setAttribute("aria-label", libelleEtatTour(texte));
}

// --- Tour injoignable ---
let relance = null;
function horsLigne() {
  document.getElementById("etat-tour")?.classList.add("hors-ligne");
  direEtatTour("Tour injoignable");
  if (!bandeauReseau) return;
  const btn = bouton("Réessayer", { classe: "petit", icone: "rafraichir", onclick: (e) => occupe(e.currentTarget, verifierTour) });
  vider(bandeauReseau, icone("alerte"), h("span", null, "La tour ne répond pas."),
    h("span", { class: "detail" }, `Vérifie que le PC est allumé et que Tailscale est connecté (${location.host}). Ce que tu notes attend ici et partira tout seul.`), btn);
  bandeauReseau.hidden = false;
  clearInterval(relance);
  relance = setInterval(verifierTour, 20000);
}
function enLigne() {
  document.getElementById("etat-tour")?.classList.remove("hors-ligne");
  if (bandeauReseau) bandeauReseau.hidden = true;
  clearInterval(relance);
  relance = null;
  majCompteurs();
  // La tour répond de nouveau : ce qui attendait part tout de suite.
  fileEnvoi.vider({ sansAttendre: true }).then(majCompteurs).catch(() => {});
}
async function verifierTour() {
  const ok = await sonder();
  if (ok) {
    if (bandeauReseau && !bandeauReseau.hidden) dire("La tour répond de nouveau.", { genre: "succes" });
    enLigne();
    vueCourante?.module?.actualiser?.();
  } else {
    horsLigne();
  }
}

// --- Signe de vie (OngletsView) ---
// Tant que Rémy est ouvert, visible et connecté, un signe de vie chaque
// minute : c'est la mesure de présence de la tour (lib/activite.js). Rien
// fenêtre cachée (l'app Windows rangée près de l'horloge) ni dans la petite
// fenêtre Noter. Un échec ne dit rien : le bandeau « tour injoignable »
// parle pour les vraies requêtes. Ce n'est pas un appel IA.
let sessionOuverte = false;
let minuteurVie = null;
function ping() {
  if (document.visibilityState !== "visible") return;
  fetch("/api/activite/ping", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", credentials: "same-origin", cache: "no-store" }).catch(() => {});
}
function signeDeVie() {
  clearInterval(minuteurVie);
  minuteurVie = null;
  if (modeNoter || !sessionOuverte || document.visibilityState !== "visible") return;
  ping();
  minuteurVie = setInterval(ping, 60000);
}

// --- Noter et palette (chargés à la demande) ---
// Noter et la palette sont chargés avec la page : ils s'ouvrent dans la même
// tâche que la touche, sans qu'une lettre tapée vite se perde ou déclenche un
// autre raccourci (Ctrl+K puis « conversations » ouvrait Noter au « n »).
export function ouvrirNoter(texte = "") {
  noter.ouvrirNoter({ texte, contexte });
}
export function ouvrirPalette() {
  palette.ouvrir({ contexte, vues: vuesVisibles(), vueCourante: () => vueCourante });
}

function aideRaccourcis() {
  const ligne = (texte, ...touches) => [h("dt", null, texte), h("dd", null, kbd(...touches))];
  feuille({
    titre: "Raccourcis clavier",
    contenu: h("dl", { class: "raccourcis" },
      ligne("Palette de commandes universelle", ctrl, "K"),
      ligne("Annuler la dernière action", ctrl, "Z"),
      ligne("Noter quelque chose", "N"),
      ligne("Studio Planification (Jour / 3j / Semaine)", "P"),
      ligne("Premier domino (5 min) / Mode Focus", "F"),
      ligne("Prochaines heures (ouvrir, fermer)", "H"),
      ligne("Chercher dans la vue", "/"),
      ...vuesVisibles().map((v, i) => ligne(v.titre, ctrl, String(i + 1))),
      ligne("Envoyer (Rémy, Noter)", "Entrée"),
      ligne("Aller à la ligne", "Maj", "Entrée"),
      ligne("Gestes d'une ligne (clic droit)", "Maj", "F10"),
      ligne("Jour ou période d'à côté", "←", "→"),
      ligne("Fermer une fenêtre", "Échap"),
      ligne("Cette aide", "?")),
  });
}

const dansUnChamp = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

function clavier(e) {
  if (e.defaultPrevented) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    ouvrirPalette();
    return;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && !dansUnChamp(document.activeElement)) {
    e.preventDefault();
    annulerDerniereAction().then((fait) => {
      if (!fait) dire("Aucune action récente à annuler ici.", { action: sait("historique-v1") || sait("historique-v2") ? { libelle: "Historique", faire: () => aller("projets/historique") } : null });
    });
    return;
  }
  if ((mod || e.altKey) && !e.shiftKey && /^[1-6]$/.test(e.key)) {
    const v = vuesVisibles()[Number(e.key) - 1];
    if (v) {
      e.preventDefault();
      aller(v.id);
    }
    return;
  }
  if (mod || e.altKey) return;
  if (document.querySelector("dialog[open]")) return;
  if (dansUnChamp(document.activeElement)) return;
  if (e.key === "n" || e.key === "N") {
    e.preventDefault();
    ouvrirNoter();
  } else if ((e.key === "p" || e.key === "P") && !modeNoter && sessionOuverte) {
    e.preventDefault();
    aller("plan");
  } else if ((e.key === "f" || e.key === "F") && !modeNoter && sessionOuverte) {
    e.preventDefault();
    import("./vues/focus.js").then((m) => m.lancerFocusRapide({ contexte, vueCourante: () => vueCourante })).catch(() => {});
  } else if ((e.key === "h" || e.key === "H") && !modeNoter && sessionOuverte) {
    // Prochaines heures : la feuille se referme elle-même sur H (une feuille ouverte bloque ce raccourci-ci).
    e.preventDefault();
    heures.basculer({ contexte });
  } else if (e.key === "/") {
    e.preventDefault();
    if (vueCourante?.module?.chercher) vueCourante.module.chercher();
    else ouvrirPalette();
  } else if (e.key === "?") {
    e.preventDefault();
    aideRaccourcis();
  }
}
export { aideRaccourcis };

// --- Session ---
async function demarrerSession() {
  let v;
  try {
    v = await chargerVersion();
  } catch (err) {
    // Hors ligne, « Noter » marche quand même : la note attend dans la file.
    if (modeNoter) return demarrerNoter();
    if (err.nature === "reseau" || err.nature === "delai") return ecranTourInjoignable(err);
    throw err;
  }
  // La petite fenêtre « Noter » de l'app Windows ne montre jamais l'écran de
  // connexion (560×300) : sans session, la note attend ici et part après la
  // reconnexion dans la fenêtre principale.
  if (modeNoter) return demarrerNoter({ sansSession: !v?.serveur });
  if (!v?.serveur) return ecranConnexion();
  sessionOuverte = true;
  usage.noter("ouverture");
  construire();
  // Avant la première vidange : une coche envoyée par la file se conclut quelle que soit la vue (« Annuler » compris).
  suivreFileCochees();
  window.addEventListener("hashchange", afficher);
  if (!location.hash) history.replaceState(null, "", "#/aujourdhui");
  await afficher();
  majCompteurs();
  // La tour vient de répondre (session ouverte) : ce qui attendait part tout de suite.
  fileEnvoi.vider({ sansAttendre: true }).then(majCompteurs).catch(() => {});
  bureau.demarrer({ aller, ouvrirNoter, contexte }).catch((err) => console.warn("Pont bureau :", err));
  // La pastille des réponses de Rémy pas encore vues (contrat F) : un module
  // d'un autre lot, chargé par son nom (absent, rien ne change ici).
  import(MODULE_NON_LUS).then((m) => m.demarrer?.(contexte)).catch(() => {});
  signeDeVie();
  // Les nouveautés d'une mise à jour, une fois, après le chargement (jamais
  // par-dessus une feuille, ni pendant une saisie, ni si l'utilisateur a déjà interagi ou changé d'onglet).
  const routeInitiale = location.hash;
  let dejaInteragi = false;
  const noterInteraction = () => { dejaInteragi = true; };
  window.addEventListener("pointerdown", noterInteraction, { once: true, capture: true, passive: true });
  window.addEventListener("keydown", noterInteraction, { once: true, capture: true, passive: true });
  window.addEventListener("hashchange", noterInteraction, { once: true, passive: true });
  setTimeout(() => {
    if (dejaInteragi || location.hash !== routeInitiale) return;
    import("./nouveautes.js").then((m) => m.auLancement({ sait, dejaInteragi: () => dejaInteragi, routeInitiale })).catch((err) => console.warn("Nouveautés :", err));
  }, 600);
}

async function ecranConnexion({ sessionExpiree = false } = {}) {
  const m = await import("./vues/connexion.js");
  // Une feuille ouverte pendant le chargement du module (un clic de plus) : fermée aussi.
  if (sessionExpiree) fermerFeuilles();
  m.monter(document.getElementById("app"), { surConnecte: () => location.reload(), sessionExpiree });
}

function ecranTourInjoignable(err) {
  const app = document.getElementById("app");
  app.className = "connexion";
  const btn = bouton("Réessayer", { classe: "plein", icone: "rafraichir", onclick: (e) => occupe(e.currentTarget, async () => {
    if (await sonder()) location.reload();
    else dire("Toujours rien : la tour ne répond pas.", { genre: "erreur" });
  }) });
  vider(app, h("div", { class: "carte" },
    h("span", { class: "marque-r", "aria-hidden": "true", style: { width: "44px", height: "44px", fontSize: "24px", borderRadius: "13px" } }, "R"),
    h("h1", null, "La tour ne répond pas"),
    h("p", { class: "aide" }, err.message),
    h("p", { class: "aide", style: { marginTop: "8px" } }, `Adresse : ${location.origin}`),
    h("div", { class: "rangee", style: { marginTop: "18px" } }, btn,
      bouton("Noter quand même", { classe: "papier", icone: "plus", kbd: "N", onclick: () => ouvrirNoter() }),
      bureau.estBureau() ? bouton("Changer l'adresse", { classe: "papier", onclick: () => bureau.changerAdresse() }) : null),
    h("p", { class: "aide", style: { marginTop: "12px" } }, "Ce que tu notes ici attend sur cet ordinateur et part tout seul quand la tour répond.")));
  setTimeout(async () => {
    if (await sonder()) location.reload();
  }, 30000);
}

async function demarrerNoter({ sansSession = false } = {}) {
  document.body.classList.add("mode-noter");
  const m = await import("./vues/noter.js");
  await m.monterFenetre(document.getElementById("app"), { contexte, sansSession });
  bureau.demarrer({ aller, ouvrirNoter, contexte, fenetre: "noter" }).catch((err) => console.warn("Pont bureau :", err));
}

// --- Lancement ---
function lancer() {
  appliquerTheme(themeChoisi());
  evenements.addEventListener("hors-ligne", horsLigne);
  evenements.addEventListener("en-ligne", enLigne);
  evenements.addEventListener("session-perdue", () => {
    // Dans la fenêtre Noter : rien ne s'efface, la note attend (voir noter.js).
    if (modeNoter) {
      noter.sessionPerdue?.();
      return;
    }
    if (document.querySelector(".connexion")) return;
    sessionOuverte = false;
    signeDeVie();
    // Une feuille restée ouverte (Gérer, la palette…) couvrirait l'écran de
    // connexion et rendrait son champ inerte : chaque clic y referait un 401 muet.
    fermerFeuilles();
    if (vueCourante) {
    fermerFeuillesNavigation();
    vueCourante.module?.demonter?.();
  }
    vueCourante = null;
    ecranConnexion({ sessionExpiree: true });
  });
  let fermerMotion = null;
  evenements.addEventListener("motion-lent", async () => {
    if (fermerMotion) return;
    let detail = "Motion limite le nombre d'écritures par minute : la tienne part dès que possible.";
    try {
      const f = await api("/api/motion/file", { delai: 4000 });
      if (f?.enFile > 0) detail = `${f.enFile} écriture${f.enFile > 1 ? "s" : ""} avant la tienne, environ ${Math.max(1, Math.round((f.attenteMs || 0) / 1000))} s.`;
    } catch {}
    fermerMotion = dire("Motion fait la queue : ne ferme pas, ça part tout seul.", { detail, duree: 0 });
  });
  evenements.addEventListener("motion-fini", () => {
    fermerMotion?.();
    fermerMotion = null;
  });
  document.addEventListener("keydown", clavier);
  // Revenue au premier plan : la vue relit ce qui a pu changer, la file part,
  // le signe de vie reprend (caché : il s'arrête).
  document.addEventListener("visibilitychange", () => {
    signeDeVie();
    if (document.visibilityState !== "visible") return;
    if (sessionOuverte && !modeNoter) usage.noter("ouverture");
    vueCourante?.module?.actualiser?.();
    if (fileEnvoi.compte()) fileEnvoi.vider().then(majCompteurs).catch(() => {});
  });
  window.addEventListener("online", () => verifierTour());
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  demarrerSession().catch((err) => {
    console.error(err);
    const app = document.getElementById("app");
    vider(app, h("div", { class: "connexion" }, h("div", { class: "carte" }, h("h1", null, "Rémy n'a pas pu démarrer"), h("p", { class: "aide" }, err.message),
      h("div", { class: "rangee", style: { marginTop: "16px" } }, bouton("Recharger", { classe: "plein", onclick: () => location.reload() }), h("a", { class: "btn papier", href: "/classique.html" }, "Interface classique")))));
  });
}

lancer();
export { api, versionTour };
