// Projets et carnet, en maître-détail : projets Motion et leurs sous-projets,
// dossiers de Remy, Idées, listes (en tuiles), rappels, catégories,
// historique, ce que Rémy sait de toi. Comme l'onglet Projets de l'iPhone
// (ProjetsView, NoeudView, RappelsView, ListeView, HistoriqueView), adapté à
// la souris : le clic droit (Maj+F10 au clavier) fait l'appui long. Tout
// s'écrit avec des identifiants fixés ici : un geste rejoué n'est pas doublé.
import { api, ecrire, remplacer, supprimer, nouvelId, seg, sait } from "../api.js";
import { h, ajouterA, vider, icone, bouton, dire, direErreur, squelette, blocErreur, vide, confirmer, demanderTexte, duree, heure, occupe, feuille, local, texteErreur } from "../ui.js";
import { couleurProjet, infoDomaine } from "../couleurs.js";
import { extraire } from "../analyse/dates.js";
import { articles as articlesDe } from "../analyse/genre.js";
import { resumeEtat, depuis, cheminEtat } from "../analyse/conversations.js";
import * as C from "../analyse/carnet.js";
import * as R from "../analyse/recherche-projets.js";
import { normaliser } from "../analyse/recherche-reglages.js";
import { surMenu, ouvrirMenu } from "../menu.js";
import { gerer, terminer, oublierCocheeAnnulee } from "./gerer.js";
import { marqueBloquee, marqueDebloque, marqueNoeud } from "../analyse/journee.js";
import { sectionNoeud } from "./gerer.js";
import { ligneRappel, ligneTriRappels, boutonFiltre, ouvrirFiltreRappels, lireFiltreLocal, nouveauRappel, retenirEtiquettes, ouvrirQuand } from "./rappels.js";
import { ouvrirTri } from "./tri-rappels.js";
// L'arbre comme vue de ce que Rémy a compris (arbre-v1, verrou-v1).
import { lireArbre, lignesNoeud, sectionFiche, champFiche, carteVerrou, barreVerrou, etatVerrou, pastilleEl, oublierArbre, cheminEl } from "./arbre.js";
import * as AR from "../analyse/arbre.js";

let racine;
let ctx;
let donnees = vides();
let selection = null; // { type, id }
let filtre = "";
let refs = {};
let tri = null; // la feuille du tri des rappels (#/projets/rappels/tri l'ouvre depuis une autre vue)
let hist = null; // l'historique affiché (filtre, pages)

function vides() {
  return { projets: null, erreurProjets: null, projetsLus: 0, dossiers: null, listes: null, rappels: null, etiquettes: null, incubateur: null, dashboard: null, reglages: null, conversations: null, arbre: null, erreurArbre: null };
}
const enModeRemy = () => donnees.reglages?.sourceTaches === "remy" || donnees.dashboard?.systeme?.taches === "remy";

export default {
  async monter(el, args, contexte) {
    racine = el;
    ctx = contexte;
    donnees = vides();
    hist = null;
    selection = lireSelection(args);
    // Chercher (12/11) : projets, tâches, dossiers, idées, listes, articles,
    // rappels, dans ce qui est déjà lu (analyse/recherche-projets.js). Entrée
    // ouvre le premier résultat ; Échap vide le champ.
    refs.recherche = h("input", { class: "champ", type: "search", placeholder: "Chercher une tâche, une liste, un rappel…", autocomplete: "off",
      "aria-label": "Chercher dans les projets, tâches, dossiers, idées, listes et rappels", "aria-controls": "projets-maitre",
      oninput: (e) => { filtre = e.target.value; dessinerMaitre(); },
      onkeydown: (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          refs.premier?.();
        } else if (e.key === "Escape" && filtre) {
          e.preventDefault();
          e.stopPropagation();
          e.target.value = filtre = "";
          dessinerMaitre();
        }
      } });
    refs.phares = h("div", { class: "zone-phares" });
    refs.maitre = h("nav", { class: "maitre", id: "projets-maitre", "aria-label": "Projets et carnet" }, squelette([0.7, 0.5, 0.8, 0.6]));
    refs.detail = h("section", { class: "detail" });
    refs.grille = h("div", { class: "maitre-detail" }, h("div", null, h("div", { class: "recherche-champ", style: { marginBottom: "12px" } }, icone("recherche"), refs.recherche, h("span", { class: "kbd" }, "/")), refs.maitre), refs.detail);
    vider(el,
      h("header", { class: "entete-ecran" },
        h("div", { class: "titres" }, h("div", { class: "sur-titre" }, "Où tu mets ton énergie"), h("h1", { class: "titre-ecran" }, "Projets & Incubateur")),
        h("div", { class: "actions-entete" },
          bouton("Incubateur", { classe: "papier", icone: "incubateur", onclick: () => aller("incubateur") }),
          bouton("Nouvelle liste", { classe: "papier", icone: "liste", onclick: nouvelleListe }),
          bouton("Nouveau dossier", { classe: "papier", icone: "dossier", onclick: () => nouveauDossier(null) }),
          bouton("Noter", { classe: "plein", icone: "plus", kbd: "N", onclick: () => ctx.noter() }))),
      refs.phares,
      refs.grille);
    lireAnnexes();
    await charger();
  },
  suivre(args) {
    selection = lireSelection(args);
    if (selection?.type !== "historique") hist = null; // relu en y revenant
    dessinerMaitre();
    dessinerDetail();
  },
  chercher() {
    refs.recherche?.focus();
  },
  actualiser() {
    lireAnnexes();
    charger({ discret: true });
  },
  demonter() {
    // La vue s'en va : le tri se ferme sans toucher à l'adresse (déjà ailleurs), ni relire.
    const t = tri;
    tri = null;
    selection = null;
    racine = null;
    t?.fermer();
  },
};

function lireSelection(args) {
  if (!args?.length) return null;
  return { type: args[0], id: args[1] ? decodeURIComponent(args[1]) : null };
}
const aller = (type, id) => ctx.aller(`projets/${type}${id ? `/${encodeURIComponent(id)}` : ""}`);
const ouvert = (type, id) => selection?.type === type && (selection.id || null) === (id || null);

async function charger({ discret = false } = {}) {
  const sinon = (capacite, chemin) => (sait(capacite) ? api(chemin) : Promise.resolve(null));
  const [p, d, l, r, e, inc, reg] = await Promise.allSettled([
    sinon("projets-v1", "/api/projets"),
    sinon("dossiers-v1", "/api/dossiers"),
    api("/api/listes"),
    api("/api/rappels"),
    sinon("etiquettes-v1", "/api/etiquettes"),
    sinon("incubateur-v1", "/api/incubateur"),
    api("/api/reglages", { delai: 8000 }),
  ]);
  const erreurs = [p, d, l, r].filter((x) => x.status === "rejected").map((x) => x.reason);
  if (reg.status === "fulfilled" && reg.value) donnees.reglages = reg.value;
  if (p.status === "fulfilled") {
    if (p.value) {
      donnees.projets = p.value;
      donnees.projetsLus = Date.now();
    }
    donnees.erreurProjets = null;
  } else donnees.erreurProjets = p.reason;
  if (d.status === "fulfilled") donnees.dossiers = d.value?.dossiers || [];
  if (l.status === "fulfilled") donnees.listes = l.value.listes || [];
  if (r.status === "fulfilled") donnees.rappels = r.value.rappels || [];
  if (e.status === "fulfilled") {
    donnees.etiquettes = e.value?.etiquettes || [];
    retenirEtiquettes(donnees.etiquettes);
  }
  if (inc.status === "fulfilled" && inc.value) {
    donnees.incubateur = Array.isArray(inc.value.elements)
      ? inc.value.elements
      : Array.isArray(inc.value.idees)
        ? inc.value.idees
        : (Array.isArray(inc.value) ? inc.value : []);
  }
  if (erreurs.length === 4) {
    vider(refs.maitre, blocErreur(erreurs[0], () => charger()));
    vider(refs.detail);
    return;
  }
  if (erreurs.length && !discret) direErreur(erreurs[0], () => charger(), "Une partie du carnet n'a pas pu être lue");
  dessinerPhares();
  dessinerMaitre();
  dessinerDetail();
  chargerArbre({ frais: discret });
}

// Les fiches de l'arbre (arbre-v1) : lues à côté, jamais bloquantes. Sans
// elles, les lignes gardent leurs comptes d'avant.
async function chargerArbre({ frais = false } = {}) {
  if (!sait("arbre-v1")) return;
  try {
    donnees.arbre = await lireArbre({ frais });
    donnees.erreurArbre = null;
  } catch (err) {
    donnees.erreurArbre = err;
  }
  if (!racine) return;
  dessinerMaitre();
  if (selection && ["motion", "dossier"].includes(selection.type)) dessinerDetail();
}
const vueNoeud = (noeud) => donnees.arbre?.parNoeud?.get(noeud) || null;
const recharger = () => charger({ discret: true });

// Ce qui n'est lu qu'à l'affichage de Projets : la mémoire et la journée
// (le tableau), l'état des conversations d'ailleurs. Une erreur ici ne dit rien :
// les lignes gardent leur texte par défaut.
function lireAnnexes() {
  api("/api/dashboard", { delai: 20000 }).then((d) => {
    donnees.dashboard = d;
    dessinerMaitre();
  }).catch(() => {});
  if (sait("conversations-externes-v1")) api(cheminEtat(), { delai: 20000 }).then((c) => {
    donnees.conversations = c;
    dessinerMaitre();
  }).catch(() => {});
}
const journee = () => {
  const j = donnees.dashboard?.journee;
  return [...(j?.items || []), ...(j?.aFaire || []), ...(j?.retard?.items || [])];
};

// --- Le maître ---
function element(type, id, texte, n, { sous = false, niveau = null, icone: ic, couleur, meta, fin, menu, href, courant } = {}) {
  const actif = courant ?? (!href && ouvert(type, id));
  // Un retrait par niveau (arbre-v1) : la profondeur se voit.
  const a = h("a", { class: `element-maitre${sous ? " sous" : ""}${niveau != null ? ` arbre-noeud${niveau > 0 ? " arbre-sous" : ""}` : ""}${meta ? " projets-deux-lignes" : ""}`, href: href || `#/projets/${type}${id ? `/${encodeURIComponent(id)}` : ""}`, "aria-current": actif ? "page" : null,
    style: niveau != null ? { "--niveau": String(niveau) } : null },
    couleur ? h("span", { class: "puce", style: { padding: 0, minHeight: 0, background: "none" } }, h("span", { class: "point", style: { background: couleur } })) : ic ? icone(ic) : null,
    meta ? h("span", { class: "projets-textes" }, h("span", { class: "t" }, texte), meta) : h("span", { class: "t" }, texte),
    fin || null, n != null ? h("span", { class: "n" }, String(n)) : null);
  if (menu) surMenu(a, menu, { titre: texte });
  return a;
}
const petit = (...contenu) => h("small", null, ...contenu);

function groupeMotion(ok) {
  const p = donnees.projets;
  const projets = p?.projets || [];
  const err = donnees.erreurProjets;
  const reessayer = () => bouton("Réessayer", { classe: "papier petit", icone: "rafraichir", onclick: (e) => {
    const b = e.currentTarget;
    b.querySelector(".lib").textContent = "…";
    occupe(b, () => charger({ discret: true }));
  } });
  let etat = null;
  const remyActif = enModeRemy();
  if (!sait("projets-v1") && !p) etat = h("p", { class: "aide" }, "Ta tour n'a pas encore la mise à jour qui lit tes projets.");
  else if (err && err.nature !== "auth") etat = h("div", { class: "projets-etat" }, h("p", { class: "aide" }, p ? `${texteErreur(err)} Voici les derniers lus.` : texteErreur(err)), reessayer());
  else if (p?.motion === false) etat = h("p", { class: "aide" }, remyActif ? "Aucun projet actif." : "Motion n'est pas branché sur ta tour : tes projets s'afficheront ici dès qu'il le sera.");
  else if (!p) etat = squelette([0.7, 0.5]);
  else if (!projets.length) etat = h("p", { class: "aide" }, remyActif ? "Aucun projet actif pour l'instant." : "Aucun projet ouvert dans Motion.");
  const dossiers = donnees.dossiers || [];
  return h("div", { class: "groupe" }, h("h2", { class: "titre-section" }, remyActif ? "Projets actifs" : "Projets Motion", projets.length ? h("span", { class: "compte" }, String(projets.length)) : null),
    etat,
    p?.motion !== false ? projets.flatMap((x) => [ok(x.nom) ? element("motion", x.id, x.nom, null, {
      couleur: couleurProjet(x.nom),
      niveau: sait("arbre-v1") ? 0 : null,
      // Ce que Rémy a compris (arbre-v1) à la place des comptes, quand il en a quelque chose.
      meta: [lignesNoeud(vueNoeud(`motion:${x.id}`)) || petit(C.detailProjet(x)), x.enRetard > 0 ? h("span", { class: "risque" }, icone("alerte"), C.phraseRetard(x.enRetard)) : null,
        marqueNoeud(x) ? h("span", { class: "marque-bloquee" }, icone("pause"), marqueNoeud(x)) : null],
      // Le statut Motion : seulement sans la pastille de l'arbre (elle en tient compte, et le dit dans sa source).
      fin: x.statut && !lignesNoeud(vueNoeud(`motion:${x.id}`)) ? h("span", { class: "pastille discrete projets-statut" }, x.statut) : null,
      menu: () => actionsProjet(x),
    }) : null, ...arbre(`motion:${x.id}`, 1, ok, dossiers)]) : null,
    p?.sansProjet > 0 ? h("p", { class: "aide projets-note" }, C.phraseSansProjet(p.sansProjet)) : null,
    p && donnees.projetsLus ? h("p", { class: "aide projets-note" }, `Liste datant ${depuis(donnees.projetsLus)}.`) : null);
}

function arbre(parent, niveau, ok, dossiers) {
  return C.enfants(dossiers, parent).filter((d) => d.id !== "idees").flatMap((d) => [
    ok(d.nom) ? element("dossier", d.id, d.nom, null, { sous: niveau > 0 && !sait("arbre-v1"), niveau: sait("arbre-v1") ? niveau : null, icone: C.iconeDossier(d),
      meta: lignesNoeud(vueNoeud(`dossier:${d.id}`)) || (C.metaDossier(d, dossiers) ? petit(C.metaDossier(d, dossiers)) : null), menu: () => actionsDossier(d),
      // Bloqué (lui, ou son parent) : projets-bloques-v1.
      fin: marqueNoeud(d) ? h("span", { class: "pastille discrete projets-bloque", title: marqueNoeud(d), "aria-label": marqueNoeud(d) }, icone("pause")) : null }) : null,
    ...arbre(d.id, niveau + 1, ok, dossiers)]);
}

function dessinerMaitre() {
  if (!refs.maitre) return;
  refs.premier = null;
  if (filtre.trim()) return dessinerRecherche();
  const ok = () => true;
  const dossiers = donnees.dossiers || [];
  const ideesIncubateur = ideesIncubateurUnifiees();
  const groupes = [
    h("div", { class: "groupe" },
      h("h2", { class: "titre-section" }, "Incubateur", ideesIncubateur.length ? h("span", { class: "compte" }, String(ideesIncubateur.length)) : null),
      element("incubateur", null, "Incubateur d'idées", ideesIncubateur.length || null, {
        icone: "incubateur",
        meta: petit("Pistes en maturation · zéro pollution d'agenda"),
      })),
    groupeMotion(ok),
  ];
  if (sait("dossiers-v1") || donnees.dossiers) {
    const idees = dossiers.find((d) => d.id === "idees");
    const racines = arbre(null, 0, ok, dossiers).filter(Boolean);
    groupes.push(h("div", { class: "groupe" }, h("h2", { class: "titre-section" }, "Dossiers"),
      ok("Idées") ? element("dossier", "idees", idees?.nom || "Idées", idees?.notes?.filter((n) => !n.fait).length || null, { icone: "ampoule" }) : null,
      racines,
      donnees.dossiers && !C.enfants(dossiers, null).some((d) => d.id !== "idees")
        ? h("p", { class: "aide projets-note" }, enModeRemy() ? "Catégories, idées, sous-projets : « Nouveau dossier » ici, ou « Projet » dans Noter." : "Catégories, idées, sous-projets sans Motion : « Nouveau dossier » ici, ou « Projet » dans Noter.") : null));
  }
  const listes = donnees.listes || [];
  groupes.push(h("div", { class: "groupe" }, h("h2", { class: "titre-section" }, "Listes"),
    ok("Listes") || ok("Toutes les listes") ? element("listes", null, "Toutes les listes", listes.length || null, { icone: "grille", menu: () => menuListes(null) }) : null,
    listes.filter((l) => ok(l.nom)).map((l) => element("liste", l.id, l.nom, l.elements?.filter((e) => !e.fait).length || null, { icone: C.iconeListe(l.nom), menu: () => menuListes(l) })),
    donnees.listes && !listes.length ? h("p", { class: "aide" }, "Pas encore de liste.") : null));
  const rappelsActifs = (donnees.rappels || []).filter((r) => !r.fait).length;
  const memoire = donnees.dashboard?.memoire;
  groupes.push(h("div", { class: "groupe" }, h("h2", { class: "titre-section" }, "Carnet"),
    ok("Rappels") ? element("rappels", null, "Rappels", rappelsActifs || null, { icone: "cloche", courant: selection?.type === "rappels" }) : null,
    ok("Catégories") ? element("categories", null, "Catégories", donnees.etiquettes?.length || null, { icone: "curseurs" }) : null,
    ok("Historique") ? element("historique", null, "Historique", null, { icone: "horloge" }) : null,
    // Ce que Rémy a compris (verrou-v1) : derrière un vrai verrou.
    sait("verrou-v1") && ok("Ce que Rémy a compris") ? element("compris", null, "Ce que Rémy a compris", null, { icone: "cadenas", meta: petit("Ses fiches, tes priorités, sa mémoire — verrouillé") }) : null,
    // Comme sur l'iPhone (Projets › Conversations) ; sur le téléphone, les
    // onglets du bas n'ont pas la place d'une sixième entrée.
    sait("conversations-externes-v1") && ok("Conversations") ? element("conversations", null, "Conversations", null, {
      href: "#/conversations", icone: "conversations", meta: petit(resumeEtat(donnees.conversations) || "Claude, T3, ChatGPT") }) : null,
    ok("Ce que Rémy sait de toi") || ok("Mémoire") ? element("memoire", null, "Ce que Rémy sait de toi", null, {
      href: "#/reglages/memoire", icone: "personne", meta: petit(C.resumeMemoire(memoire)) }) : null));
  vider(refs.maitre, groupes);
  refs.grille.classList.toggle("detail-ouvert", Boolean(selection));
  refs.grille.classList.toggle("avec-arbre", Boolean(donnees.arbre));
}

// --- Chercher (12/11) ---

const ICONE_GENRE = { projet: "pile", tache: "coche", dossier: "dossier", note: "ampoule", liste: "liste", article: "liste", rappel: "cloche" };
const FAIT_GENRE = { tache: "faite", note: "relue", article: "pris", rappel: "fait" };

/** Les écrans du carnet dont le nom répond (« Catégories », « Historique »…), comme avant la recherche. */
function allerA(requete) {
  const q = normaliser(requete.trim());
  const ok = (...noms) => noms.some((n) => normaliser(n).includes(q));
  const memoire = donnees.dashboard?.memoire;
  return [
    ok("Incubateur", "Idées") ? element("incubateur", null, "Incubateur d'idées", ideesIncubateurUnifiees().length || null, { icone: "incubateur" }) : null,
    ok("Toutes les listes") ? element("listes", null, "Toutes les listes", (donnees.listes || []).length || null, { icone: "grille" }) : null,
    ok("Rappels") ? element("rappels", null, "Rappels", (donnees.rappels || []).filter((r) => !r.fait).length || null, { icone: "cloche", courant: selection?.type === "rappels" }) : null,
    ok("Catégories", "Étiquettes") ? element("categories", null, "Catégories", donnees.etiquettes?.length || null, { icone: "curseurs" }) : null,
    ok("Historique") ? element("historique", null, "Historique", null, { icone: "horloge" }) : null,
    sait("conversations-externes-v1") && ok("Conversations") ? element("conversations", null, "Conversations", null, { href: "#/conversations", icone: "conversations" }) : null,
    ok("Ce que Rémy sait de toi", "Mémoire") ? element("memoire", null, "Ce que Rémy sait de toi", null, { href: "#/reglages/memoire", icone: "personne", meta: petit(C.resumeMemoire(memoire)) }) : null,
  ].filter(Boolean);
}

/** Ouvre ce qu'un résultat désigne : son écran, et pour une tâche ou un rappel, sa feuille. */
function ouvrirTrouve(t) {
  const c = t.cible;
  if (c.type === "projet") return aller("motion", c.id);
  if (c.type === "dossier") return aller("dossier", c.id);
  if (c.type === "liste") return aller("liste", c.id);
  if (c.type === "rappel") {
    aller("rappels");
    const r = (donnees.rappels || []).find((x) => x.id === c.id);
    if (r) ouvrirQuand(r, { apres: recharger });
    return;
  }
  if (c.type === "tache") {
    // Le projet (ou le sous-projet où elle est rangée) à l'écran, la tâche dans « Gérer ».
    const p = donnees.projets?.projets?.find((x) => (x.liste || []).some((y) => y.id === c.id));
    const d = (donnees.dossiers || []).find((x) => (x.taches || []).includes(c.id));
    if (d) aller("dossier", d.id);
    else if (p) aller("motion", p.id);
    gerer(elementTache(c.tache, c.projet), { apres: () => setTimeout(recharger, 600), contexte: ctx });
  }
}

const hrefTrouve = (c) => (c.type === "projet" ? `#/projets/motion/${encodeURIComponent(c.id)}`
  : c.type === "dossier" ? `#/projets/dossier/${encodeURIComponent(c.id)}`
  : c.type === "liste" ? `#/projets/liste/${encodeURIComponent(c.id)}` : null);

function ligneTrouvee(t) {
  const titre = h("span", { class: "t" }, t.morceaux.map((m) => (m.trouve ? h("mark", null, m.texte) : m.texte)));
  const bits = [t.contexte, t.genre === "rappel" && typeof t.quand === "number" ? C.quandRappel(t.quand) : null, t.fait ? FAIT_GENRE[t.genre] : null].filter(Boolean);
  const ic = t.genre === "article" ? C.iconeListe(t.contexte) : ICONE_GENRE[t.genre];
  const contenu = [t.genre === "projet" ? h("span", { class: "puce", style: { padding: 0, minHeight: 0, background: "none" } }, h("span", { class: "point", style: { background: couleurProjet(t.titre) } })) : icone(ic),
    h("span", { class: "projets-textes" }, titre, bits.length ? petit(bits.join(" · ")) : null)];
  const href = hrefTrouve(t.cible);
  const classe = `element-maitre projets-deux-lignes projets-trouve${t.fait ? " fait" : ""}`;
  const libelle = `${t.titre}${bits.length ? `, ${bits.join(", ")}` : ""}`;
  // Un lien pour ce qui a son adresse ; un bouton pour ce qui ouvre une feuille (tâche, rappel).
  if (href) return h("a", { class: classe, href, "aria-label": libelle }, contenu);
  return h("button", { type: "button", class: classe, "aria-label": libelle, "aria-haspopup": "dialog", onclick: () => ouvrirTrouve(t) }, contenu);
}

function dessinerRecherche() {
  // null : les projets sont encore en lecture (la phrase de l'état vide le dit).
  const enLecture = !donnees.projets && sait("projets-v1") && !donnees.erreurProjets;
  const projets = donnees.projets ? (donnees.projets.motion === false ? [] : donnees.projets.projets || []) : enLecture ? null : [];
  const r = R.chercher(filtre, { projets, dossiers: donnees.dossiers, listes: donnees.listes, rappels: donnees.rappels });
  const carnet = allerA(filtre);
  const premier = r.groupes[0]?.trouves[0];
  refs.premier = premier ? () => ouvrirTrouve(premier) : carnet[0] ? () => carnet[0].click() : null;
  const groupes = r.groupes.map((g) => h("div", { class: "groupe", role: "group", "aria-label": g.titre },
    h("h2", { class: "titre-section" }, g.titre, h("span", { class: "compte" }, String(g.trouves.length + g.reste))),
    g.trouves.map(ligneTrouvee),
    g.reste ? h("p", { class: "aide projets-note" }, R.phraseReste(g.reste)) : null));
  const total = r.total + carnet.length;
  vider(refs.maitre,
    h("p", { class: "aide projets-recherche-tete", role: "status" }, total ? (r.total ? r.enTete : "Dans le carnet") : ""),
    !total ? h("div", { class: "projets-recherche-vide" }, vide(r.titreVide, r.detailVide)) : null,
    groupes,
    carnet.length ? h("div", { class: "groupe" }, h("h2", { class: "titre-section" }, "Aller à"), carnet) : null,
    // Ce qui n'est pas encore lu ne se cherche pas : on le dit.
    donnees.listes === null || donnees.rappels === null ? h("p", { class: "aide projets-note" }, "Lecture du carnet en cours…") : null);
  refs.grille.classList.toggle("detail-ouvert", Boolean(selection));
}

// --- Le détail ---
function retourMobile() {
  return h("a", { class: "btn texte petit lien-retour-projets", href: "#/projets" }, icone("retour"), "Projets");
}

function dessinerDetail() {
  if (!refs.detail) return;
  dessinerPhares();
  if (!selection) {
    vider(refs.detail, vueEnsembleProjets());
    return;
  }
  const { type, id } = selection;
  try {
    if (type === "incubateur") return detailIncubateur();
    if (type === "motion") return detailMotion(id);
    if (type === "dossier") return detailDossier(id);
    if (type === "listes") return detailListes();
    if (type === "liste") return detailListe(id);
    if (type === "rappels") return detailRappels(id);
    if (type === "categories") return detailCategories();
    if (type === "historique") return detailHistorique();
    if (type === "compris") return detailCompris();
  } catch (err) {
    console.error(err);
    vider(refs.detail, h("section", { class: "carte" }, blocErreur(err, recharger)));
    return;
  }
  vider(refs.detail, h("section", { class: "carte" }, vide("Introuvable", "Cet élément n'existe plus.")));
}

function carteDetail(surTitre, titre, actions, ...contenu) {
  return h("section", { class: "carte" }, retourMobile(),
    h("div", { class: "entete-ecran", style: { marginBottom: "12px" } },
      h("div", { class: "titres" }, surTitre ? h("div", { class: "sur-titre" }, surTitre) : null, h("h2", { class: "titre-ecran", style: { fontSize: "28px" } }, titre)),
      actions ? h("div", { class: "actions-entete" }, actions) : null),
    ...contenu);
}
const titreSection = (texte, compte, { danger = false } = {}) =>
  h("h3", { class: `titre-section projets-section${danger ? " danger" : ""}` }, texte, compte ? h("span", { class: "compte" }, String(compte)) : null);

// --- Projets Motion ---

/** « En parler à Rémy » : la question préparée dans une nouvelle conversation, jamais envoyée seule. */
function enParler(p, noeud = `motion:${p.id}`) {
  local.ecrire("remy-question", { texte: C.questionProjet(p.nom), a: Date.now() });
  // La conversation qui en naît est rattachée à ce nœud (arbre-v1).
  if (sait("arbre-v1")) local.ecrire("remy-noeud", { noeud, a: Date.now() });
  ctx.aller("remy/nouvelle");
}

/** La fiche en tête du détail d'un nœud : squelette tant que l'arbre se lit, rien sur une tour d'avant. */
function ficheDuNoeud(noeud, nom) {
  if (!sait("arbre-v1")) return null;
  const vue = vueNoeud(noeud);
  if (vue) return sectionFiche(vue, { parNoeud: donnees.arbre.parNoeud, enParler: true, apres: () => dessinerMaitre() });
  if (donnees.erreurArbre) return h("div", { class: "arbre-fiche" }, h("p", { class: "aide" }, `Ce que Rémy a compris de « ${nom} » n'a pas pu être lu : ${texteErreur(donnees.erreurArbre)}`),
    bouton("Réessayer", { classe: "papier petit", icone: "rafraichir", onclick: (e) => occupe(e.currentTarget, () => chargerArbre({ frais: true })) }));
  if (!donnees.arbre) return h("div", { class: "arbre-fiche" }, squelette([0.5, 0.8, 0.6]));
  return null;
}
const actionsProjet = (p) => [
  { libelle: "En parler à Rémy", icone: "remy", faire: () => enParler(p) },
  sait("dossiers-v1") ? { libelle: "Nouveau sous-projet", icone: "plus", faire: () => nouveauDossier(`motion:${p.id}`) } : null,
];

function ligneDossier(d) {
  const meta = C.metaDossier(d, donnees.dossiers || []);
  const li = h("li", { class: "ligne cliquable", tabindex: "0", role: "link", onclick: () => aller("dossier", d.id), onkeydown: (e) => { if (e.key === "Enter") aller("dossier", d.id); } },
    h("span", { class: "projets-icone" }, icone(C.iconeDossier(d))),
    h("div", { class: "corps" }, h("div", { class: "titre-ligne" }, d.nom), meta ? h("div", { class: "meta" }, meta) : null), icone("chevron"));
  surMenu(li, () => actionsDossier(d), { titre: d.nom });
  return li;
}

function detailMotion(id) {
  if (!donnees.projets) {
    if (donnees.erreurProjets) return vider(refs.detail, h("section", { class: "carte" }, blocErreur(donnees.erreurProjets, () => charger())));
    return vider(refs.detail, h("section", { class: "carte" }, squelette()));
  }
  const p = donnees.projets?.projets?.find((x) => x.id === id);
  const remyActif = enModeRemy();
  if (!p) return vider(refs.detail, h("section", { class: "carte" }, vide("Projet introuvable", remyActif ? "Il a peut-être été archivé." : "Il a peut-être été archivé dans Motion.")));
  const dossiers = donnees.dossiers || [];
  const sous = C.enfants(dossiers, `motion:${p.id}`);
  const taches = C.tachesHorsSousProjets(p, dossiers);
  const avecDossiers = sait("dossiers-v1");
  vider(refs.detail, carteDetail(remyActif ? "Projet actif" : "Projet Motion", p.nom, [
    bouton("En parler à Rémy", { classe: "papier petit", icone: "remy", titre: "Prépare la question dans une nouvelle conversation, sans l'envoyer", onclick: () => enParler(p) }),
    avecDossiers ? bouton("Sous-projet", { classe: "papier petit", icone: "plus", onclick: () => nouveauDossier(`motion:${p.id}`) }) : null],
  ficheDuNoeud(`motion:${p.id}`, p.nom),
  h("div", { class: "projets-tete-projet" },
    h("p", { class: "aide" }, C.detailProjet(p)),
    p.enRetard > 0 ? h("span", { class: "risque" }, icone("alerte"), C.phraseRetard(p.enRetard)) : null,
    p.statut ? h("span", { class: "pastille discrete" }, p.statut) : null),
  sait("projets-bloques-v1") ? sectionNoeud({ id: `motion:${p.id}`, titre: p.nom, bloquePar: p.bloquePar, debloque: p.debloque, fini: p.fini, parentBloque: p.parentBloque }, { apres: recharger }) : null,
  avecDossiers ? [
    titreSection("Sous-projets", sous.length),
    sous.length ? h("ul", { class: "liste" }, sous.map(ligneDossier)) : null,
    h("button", { type: "button", class: "btn texte projets-ajout", onclick: () => nouveauDossier(`motion:${p.id}`) }, icone("plus"), h("span", { class: "lib" }, "Nouveau sous-projet")),
    !remyActif ? h("p", { class: "aide" }, "Les sous-projets vivent dans Remy : l'API Motion n'a pas de hiérarchie.") : null,
  ] : null,
  titreSection(remyActif ? "Tâches actives" : "Tâches Motion", taches.length),
  taches.length ? h("ul", { class: "liste" }, taches.map((t) => ligneTacheMotion(t, p.nom, { noeud: `motion:${p.id}`, dans: null })))
    : vide(null, "Aucune tâche ouverte hors sous-projets.")));
}

/** Gérer une tâche : celle de la journée si elle y est, sinon telle que le projet la décrit. */
function elementTache(t, projet) {
  const duJour = journee().find((x) => x.id === t.id && x.type !== "rdv" && x.debut != null && x.type !== "sans-creneau");
  if (duJour) return { ...duJour, bloqueePar: duJour.bloqueePar ?? t.bloqueePar, debloque: duJour.debloque ?? t.debloque };
  return {
    type: "sans-creneau", id: t.id, titre: t.titre, echeance: t.echeance, duree: t.duree, priorite: t.priorite, projet, debut: null,
    // « bloquée par » / « débloque » (taches-dependances-v1), lus avec le projet
    ...(t.bloqueePar?.length ? { bloqueePar: t.bloqueePar, bloquee: true, raison: `après « ${t.bloqueePar[0].nom} »` } : {}),
    ...(t.debloque?.length ? { debloque: t.debloque } : {}),
    ...(t.projetBloque ? { projetBloque: t.projetBloque, bloquee: true } : {}),
  };
}

/** Ranger une tâche dans un sous-projet, ou l'en sortir : tout de suite à l'écran, rétabli si la tour refuse. */
async function ranger(t, dossierId, { silencieux = false } = {}) {
  const avant = (donnees.dossiers || []).map((d) => ({ ...d, taches: [...(d.taches || [])] }));
  const precedent = avant.find((d) => d.taches.includes(t.id))?.id || null;
  donnees.dossiers = avant.map((d) => ({ ...d, taches: d.id === dossierId ? [...d.taches.filter((x) => x !== t.id), t.id] : d.taches.filter((x) => x !== t.id) }));
  dessinerMaitre();
  dessinerDetail();
  try {
    await remplacer(`/api/rattachements/${seg(t.id)}`, { dossier: dossierId });
    if (silencieux) return;
    const nom = (donnees.dossiers || []).find((d) => d.id === dossierId)?.nom;
    dire(dossierId ? `« ${t.titre} » rangée dans « ${nom} ».` : `« ${t.titre} » sortie du sous-projet.`, { genre: "succes",
      action: { libelle: "Annuler", faire: () => ranger(t, precedent, { silencieux: true }) } });
  } catch (err) {
    donnees.dossiers = avant;
    dessinerMaitre();
    dessinerDetail();
    if (err.nature !== "auth") dire(`La tâche n'a pas été rangée : ${texteErreur(err).replace(/\.$/, "")}.`, { genre: "erreur" });
  }
}

/** Le chemin d'un sous-dossier depuis la racine (« Site vitrine › Pages »), pour le menu. */
function chemin(d) {
  const noms = [d.nom];
  const tous = donnees.dossiers || [];
  for (let p = tous.find((x) => x.id === d.parent), n = 0; p && n < 30; p = tous.find((x) => x.id === p.parent), n++) noms.unshift(p.nom);
  return noms.join(" › ");
}

function actionsTache(t, { noeud, dans, ancre, projet }) {
  const ou = C.rangements(donnees.dossiers || [], noeud).filter((d) => d.id !== dans);
  return [
    { libelle: "Gérer…", icone: "curseurs", faire: () => gerer(elementTache(t, projet), { apres: () => setTimeout(recharger, 600), contexte: ctx }) },
    ou.length ? { libelle: "Ranger dans…", icone: "dossier", faire: () => ouvrirMenu(ancre(), ou.map((d) => ({ libelle: chemin(d), icone: C.iconeDossier(d), faire: () => ranger(t, d.id) })), { titre: "Ranger dans…" }) } : null,
    dans ? { libelle: "Sortir du sous-projet", icone: "retour", faire: () => ranger(t, null) } : null,
  ];
}

function ligneTacheMotion(t, projet, { noeud, dans }) {
  const e = elementTache(t, projet);
  const li = h("li", { class: "ligne ligne-tache projets-tache", style: { "--couleur": couleurProjet(projet) } });
  const caseB = h("button", { type: "button", class: "case", role: "checkbox", "aria-checked": "false", "aria-label": `Terminer « ${t.titre} »` });
  caseB.addEventListener("click", () => terminer(e, { retirer: () => { li.hidden = true; }, remettre: () => { li.hidden = false; }, apres: () => setTimeout(recharger, 600) }));
  const actions = () => actionsTache(t, { noeud, dans, projet, ancre: () => li });
  const plus = bouton("", { classe: "texte icone projets-plus", icone: "points", etiquette: `Gestes de « ${t.titre} »`, titre: "Ranger, gérer (clic droit aussi)" });
  plus.addEventListener("click", () => ouvrirMenu(plus, actions(), { titre: t.titre }));
  ajouterA(li, caseB,
    h("div", { class: "corps cliquable", role: "button", tabindex: "0", onclick: () => gerer(e, { apres: () => setTimeout(recharger, 600), contexte: ctx }), onkeydown: (ev) => { if (ev.key === "Enter") gerer(e, { apres: recharger, contexte: ctx }); } },
      h("div", { class: "titre-ligne" }, t.titre),
      h("div", { class: "meta" }, t.echeance ? h("span", { class: t.echeance < Date.now() ? "risque" : "" }, `échéance ${C.quandRappel(t.echeance)}`) : null, t.duree ? h("span", null, duree(t.duree)) : null),
      t.bloqueePar?.length || t.projetBloque ? h("div", { class: "marque-bloquee" }, icone("pause"), marqueBloquee(null, t.bloqueePar, t.projetBloque)) : null,
      marqueDebloque(t.debloque) ? h("div", { class: "marque-debloque" }, icone("fleche"), marqueDebloque(t.debloque)) : null),
    plus);
  surMenu(li, actions, { titre: t.titre });
  return li;
}

// Une tâche rangée dans un dossier : son titre retrouvé, « avant le … · durée » ;
// un clic la gère si on la connaît (la journée, ou la liste de son projet).
function ligneTacheRangee(t, d) {
  const projet = t.projet || null;
  const connue = !t.inconnue;
  const li = h("li", { class: "ligne projets-tache" });
  const actions = () => actionsTache(t, { noeud: d.id, dans: d.id, projet, ancre: () => li });
  const plus = bouton("", { classe: "texte icone projets-plus", icone: "points", etiquette: `Gestes de « ${t.titre} »`, titre: "Ranger, sortir (clic droit aussi)" });
  plus.addEventListener("click", () => ouvrirMenu(plus, connue ? actions() : actions().filter((a) => a && a.libelle !== "Gérer…"), { titre: t.titre }));
  const meta = C.metaTache(t, duree);
  const ouvrir = () => gerer(elementTache(t, projet), { apres: () => setTimeout(recharger, 600), contexte: ctx });
  ajouterA(li, h("span", { class: "projets-icone" }, icone("liste")),
    h("div", connue ? { class: "corps cliquable", role: "button", tabindex: "0", onclick: ouvrir, onkeydown: (ev) => { if (ev.key === "Enter") ouvrir(); } } : { class: "corps" },
      h("div", { class: "titre-ligne" }, t.titre), meta ? h("div", { class: "meta" }, meta) : null,
      t.bloqueePar?.length || t.projetBloque ? h("div", { class: "marque-bloquee" }, icone("pause"), marqueBloquee(null, t.bloqueePar, t.projetBloque)) : null,
      marqueDebloque(t.debloque) ? h("div", { class: "marque-debloque" }, icone("fleche"), marqueDebloque(t.debloque)) : null),
    plus);
  surMenu(li, () => (connue ? actions() : actions().filter((a) => a && a.libelle !== "Gérer…")), { titre: t.titre });
  return li;
}

// --- Dossiers ---

const actionsDossier = (d) => d.id === "idees" ? [] : [
  { libelle: "Nouveau sous-projet", icone: "plus", faire: () => nouveauDossier(d.id) },
  { libelle: "Renommer", icone: "crayon", faire: () => renommerDossier(d) },
  !enModeRemy() && C.peutAllerDansMotion(d) && sait("projets-v1") ? { libelle: "Aussi dans Motion…", icone: "pile", faire: () => aussiDansMotion(d) } : null,
  { libelle: "Supprimer", icone: "corbeille", danger: true, faire: () => supprimerDossier(d) },
];

function detailDossier(id) {
  if (!donnees.dossiers) return vider(refs.detail, h("section", { class: "carte" }, squelette()));
  let d = donnees.dossiers.find((x) => x.id === id);
  if (!d && id === "idees") d = { id: "idees", nom: "Idées", parent: null, notes: [], taches: [], absent: true };
  if (!d) return vider(refs.detail, h("section", { class: "carte" }, vide("Dossier introuvable", "Il a peut-être été supprimé.")));
  const sous = C.enfants(donnees.dossiers, d.id);
  const champ = h("input", { class: "champ", type: "text", placeholder: d.id === "idees" ? "Une idée à garder…" : "Une idée, une note…", "aria-label": "Nouvelle note" });
  const ajouter = async () => {
    const texte = champ.value.trim();
    if (!texte) return champ.focus();
    try {
      if (d.absent) await remplacer("/api/dossiers/idees", { nom: "Idées", parent: null, ordre: -2 });
      await ecrire(`/api/dossiers/${seg(d.id)}/notes`, { notes: [{ id: nouvelId(), texte: texte.slice(0, 500), fait: false }] });
      champ.value = "";
      await recharger();
      refs.detail.querySelector("input.champ")?.focus();
    } catch (err) {
      direErreur(err, null, "La note n'a pas été ajoutée");
    }
  };
  champ.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ajouter(); } });
  const parentNom = d.parent?.startsWith("motion:") ? donnees.projets?.projets?.find((p) => `motion:${p.id}` === d.parent)?.nom : donnees.dossiers.find((x) => x.id === d.parent)?.nom;
  const notes = [...(d.notes || [])].sort((a, b) => Number(a.fait) - Number(b.fait));
  const taches = C.tachesRangees(d, donnees.projets?.projets || [], journee());
  const motionBtn = !enModeRemy() && C.peutAllerDansMotion(d) && sait("projets-v1")
    ? bouton("Aussi dans Motion…", { classe: "papier petit", icone: "pile", titre: "Faire de ce dossier un projet Motion", onclick: (e) => aussiDansMotion(d, e.currentTarget) }) : null;
  vider(refs.detail, carteDetail(d.id === "idees" ? "Rien n'est planifié" : parentNom ? `Dans « ${parentNom} »` : d.projetMotion ? "Dossier, aussi dans Motion" : "Dossier", d.nom,
    d.id === "idees" ? null : [
      sait("arbre-v1") ? bouton("En parler à Rémy", { classe: "papier petit", icone: "remy", titre: "Prépare la question dans une nouvelle conversation, rattachée à cette branche", onclick: () => enParler(d, `dossier:${d.id}`) }) : null,
      motionBtn,
      bouton("", { classe: "texte icone", icone: "plus", etiquette: "Nouveau sous-projet", titre: "Nouveau sous-projet", onclick: () => nouveauDossier(d.id) }),
      bouton("", { classe: "texte icone", icone: "crayon", etiquette: "Renommer", titre: "Renommer", onclick: () => renommerDossier(d) }),
      bouton("", { classe: "texte icone", icone: "corbeille", etiquette: "Supprimer le dossier", titre: "Supprimer le dossier", onclick: () => supprimerDossier(d) })],
    d.id === "idees" ? null : [
      d.absent ? null : ficheDuNoeud(`dossier:${d.id}`, d.nom),
      sait("projets-bloques-v1") && !d.absent ? sectionNoeud({ id: `dossier:${d.id}`, titre: d.nom, bloquePar: d.bloquePar, debloque: d.debloque, fini: d.fini, parentBloque: d.parentBloque }, { apres: recharger }) : null,
      sous.length ? [titreSection("Sous-projets", sous.length), h("ul", { class: "liste" }, sous.map(ligneDossier))] : null,
      titreSection("Tâches rangées ici", taches.length),
      taches.length ? h("ul", { class: "liste" }, taches.map((t) => ligneTacheRangee(t, d))) : vide(null, "Range ici des tâches depuis le projet (clic droit sur une tâche)."),
      titreSection("Idées et notes", notes.filter((n) => !n.fait).length),
    ],
    h("div", { class: "ajout-ligne" }, champ, bouton("Ajouter", { classe: "plein", onclick: (e) => occupe(e.currentTarget, ajouter) })),
    notes.length ? h("ul", { class: "liste", style: { marginTop: "12px" } }, notes.map((n) => ligneNote(d, n))) : vide(null, d.id === "idees" ? "Pas encore d'idée. Une pensée floue notée avec N arrive ici." : "Pas encore de note.")));
}

function ligneNote(d, n) {
  const caseB = h("button", { type: "button", class: "case", role: "checkbox", "aria-checked": String(Boolean(n.fait)), "aria-label": n.fait ? `« ${n.texte} » : relue` : `Marquer « ${n.texte} » comme relue` });
  caseB.addEventListener("click", async () => {
    const fait = !n.fait;
    caseB.setAttribute("aria-checked", String(fait));
    try {
      await ecrire(`/api/dossiers/${seg(d.id)}/notes`, { notes: [{ id: n.id, texte: n.texte, fait }] });
      n.fait = fait;
      dessinerDetail();
      dessinerMaitre();
    } catch (err) {
      caseB.setAttribute("aria-checked", String(n.fait));
      direErreur(err, null, "La note n'a pas été cochée");
    }
  });
  return h("li", { class: `ligne${n.fait ? " faite" : ""}` }, caseB, h("div", { class: "corps" }, h("div", { class: "titre-ligne" }, n.texte)),
    bouton("", { classe: "texte icone", icone: "corbeille", etiquette: `Supprimer « ${n.texte} »`, onclick: async (e) => {
      await occupe(e.currentTarget, async () => {
        try {
          await supprimer(`/api/dossiers/${seg(d.id)}/notes/${seg(n.id)}`);
          d.notes = d.notes.filter((x) => x.id !== n.id);
          dessinerDetail();
          dessinerMaitre();
          dire("Supprimée.", { action: { libelle: "Annuler", faire: async () => { await ecrire(`/api/dossiers/${seg(d.id)}/notes`, { notes: [n] }).catch(direErreur); recharger(); } } });
        } catch (err) {
          direErreur(err, null, "La note n'a pas été retirée");
        }
      });
    } }));
}

const phraseEchec = (debut, err) => `${debut} : ${texteErreur(err).replace(/\.$/, "")}.`;

async function nouveauDossier(parent) {
  const nom = (await demanderTexte(parent ? "Nouveau sous-projet" : "Nouveau dossier", { etiquette: "Nom", libelle: "Créer", placeholder: parent ? "Nom" : "Catégorie, projet perso…" }))?.trim().slice(0, 120);
  if (!nom) return;
  const id = nouvelId();
  const freres = C.enfants(donnees.dossiers || [], parent);
  const ordre = Math.max(-1, ...freres.map((d) => d.ordre ?? -1)) + 1;
  try {
    await remplacer(`/api/dossiers/${seg(id)}`, { nom, parent, ordre });
    dire(`« ${nom} » créé.`, { genre: "succes" });
    await recharger();
    aller("dossier", id);
  } catch (err) {
    if (err.nature !== "auth") dire(phraseEchec(`« ${nom} » n'a pas été créé`, err), { genre: "erreur" });
  }
}
async function renommerDossier(d) {
  const nom = (await demanderTexte("Renommer", { valeur: d.nom, libelle: "Renommer", etiquette: "Nom" }))?.trim().slice(0, 120);
  if (!nom || nom === d.nom) return;
  try {
    await remplacer(`/api/dossiers/${seg(d.id)}`, { nom, parent: d.parent, ordre: d.ordre ?? 0 });
    await recharger();
    dire("Renommé.", { genre: "succes" });
  } catch (err) {
    if (err.nature !== "auth") dire(phraseEchec("Le dossier n'a pas été renommé", err), { genre: "erreur" });
  }
}

/** Supprime le dossier et son contenu ; « Annuler » remet tout : sous-dossiers, notes, tâches rangées. */
async function supprimerDossier(d) {
  if (!(await confirmer(`Supprimer « ${d.nom} » ?`, { detail: "Les sous-projets et les idées partent avec ; les tâches Motion restent dans Motion. « Annuler » juste après.", libelle: "Supprimer le dossier et son contenu", danger: true }))) return;
  // La copie se fait sur une lecture fraîche : un sous-dossier ou une tâche
  // rangée depuis l'iPhone revient aussi avec « Annuler ».
  const frais = await api("/api/dossiers").then((r) => r?.dossiers).catch(() => null);
  const copie = C.aRestaurer(frais || donnees.dossiers || [], d.id);
  try {
    await supprimer(`/api/dossiers/${seg(d.id)}`);
  } catch (err) {
    if (err.nature !== "auth") dire(phraseEchec(`« ${d.nom} » n'a pas été supprimé`, err), { genre: "erreur" });
    return;
  }
  dire(`« ${d.nom} » supprimé.`, { genre: "succes", duree: 9000, action: { libelle: "Annuler", faire: () => restaurer(copie) } });
  if (selection?.type === "dossier" && copie.some((x) => x.id === selection.id)) {
    if (d.parent?.startsWith("motion:")) aller("motion", d.parent.slice(7));
    else if (d.parent) aller("dossier", d.parent);
    else ctx.aller("projets");
  }
  recharger();
}
async function restaurer(copie) {
  const echecs = [];
  const remis = [];
  for (const d of copie) {
    try {
      await remplacer(`/api/dossiers/${seg(d.id)}`, { nom: d.nom, parent: d.parent ?? null, ordre: d.ordre ?? 0 });
    } catch (err) {
      echecs.push(err);
      continue;
    }
    remis.push(d);
    for (const t of d.taches) await remplacer(`/api/rattachements/${seg(t)}`, { dossier: d.id }).catch((err) => echecs.push(err));
  }
  // Les idées reviennent avec leur dossier (la tour les garde) : seules celles
  // qui manquent à la relecture repartent, par envois de 100.
  if (remis.some((d) => d.notes.length)) {
    try {
      const lus = (await api("/api/dossiers"))?.dossiers || [];
      for (const e of C.notesARemettre(remis, lus)) await ecrire(`/api/dossiers/${seg(e.dossier)}/notes`, { notes: e.notes }).catch((err) => echecs.push(err));
    } catch (err) {
      echecs.push(err);
    }
  }
  await recharger();
  if (echecs.length) direErreur(echecs[0], () => restaurer(copie), "Pas tout remis");
  else dire("Remis comme avant.", { genre: "succes" });
}

/** Un dossier racine devient aussi un projet Motion (grand projet durable). */
async function aussiDansMotion(d, btn = null) {
  if (!(await confirmer(`Créer « ${d.nom} » dans Motion ?`, { detail: "Pour un grand projet durable. Motion ne permet pas de le supprimer ou de le renommer depuis Rémy : ce sera à faire dans Motion.", libelle: "Créer le projet Motion" }))) return;
  const attente = btn ? null : dire(`Motion crée « ${d.nom} »…`, { duree: 0 });
  await occupe(btn, async () => {
    try {
      await remplacer(`/api/dossiers/${seg(d.id)}`, { nom: d.nom, parent: null, ordre: d.ordre ?? 0, motion: true }, { delai: 45000 });
      attente?.();
      dire(`« ${d.nom} » est aussi un projet Motion.`, { genre: "succes" });
      await recharger();
    } catch (err) {
      attente?.();
      if (err.nature !== "auth") dire(C.phraseRefusMotion(texteErreur(err)), { genre: "erreur" });
    }
  });
}

// --- Listes ---

const disposition = () => local.lire(C.CLE_DISPOSITION, 0);
function choisirDisposition(ancre) {
  const actuelle = Number(disposition()) || 0;
  ouvrirMenu(ancre, C.DISPOSITIONS.map(([v, lib]) => ({ libelle: lib, icone: v === actuelle ? "coche" : null, faire: () => {
    local.ecrire(C.CLE_DISPOSITION, v);
    if (selection?.type === "listes") dessinerDetail();
    dire(`Disposition : ${lib.toLowerCase()}.`);
  } })), { titre: "Disposition" });
}
/** L'appui long d'une tuile : créer, disposer, et pour une liste, la renommer ou la supprimer. */
const menuListes = (l, ancre) => [
  { libelle: "Nouvelle liste", icone: "plus", faire: nouvelleListe },
  { libelle: "Disposition…", icone: "grille", faire: () => choisirDisposition(ancre?.() || refs.detail.querySelector(".projets-tuiles, .projets-tuile-vide") || refs.detail) },
  l ? { libelle: "Renommer", icone: "crayon", faire: () => renommerListe(l) } : null,
  l ? { libelle: "Supprimer", icone: "corbeille", danger: true, faire: () => supprimerListe(l) } : null,
];

function detailListes() {
  if (!donnees.listes) return vider(refs.detail, h("section", { class: "carte" }, squelette()));
  const listes = donnees.listes;
  const plus = bouton("", { classe: "texte icone", icone: "plus", etiquette: "Nouvelle liste, disposition", titre: "Nouvelle liste, disposition" });
  plus.addEventListener("click", () => ouvrirMenu(plus, menuListes(null, () => plus), { titre: "Listes" }));
  const colonnes = C.colonnesListes(disposition(), listes.length);
  const tuiles = listes.length
    ? h("div", { class: "projets-tuiles" }, listes.map((l) => {
        const couleur = couleurProjet(l.nom);
        const a = h("a", { class: `projets-tuile${colonnes === 1 ? " large" : ""}`, href: `#/projets/liste/${encodeURIComponent(l.id)}`, "aria-label": `${l.nom}, ${C.resteListe(l)}` },
          h("span", { class: "projets-tuile-icone", style: { color: couleur, background: `color-mix(in srgb, ${couleur} 14%, transparent)` } }, icone(C.iconeListe(l.nom))),
          h("span", { class: "projets-tuile-textes" }, h("strong", null, l.nom), h("span", null, C.resteListe(l))),
          colonnes === 1 ? icone("chevron") : null);
        surMenu(a, () => menuListes(l, () => a), { titre: l.nom });
        return a;
      }))
    : (() => {
        const v = h("div", { class: "projets-tuile-vide", tabindex: "0" }, "« + » (ou clic droit ici) pour créer ta première liste : courses, anniversaires…");
        surMenu(v, () => menuListes(null, () => v), { titre: "Listes" });
        return v;
      })();
  tuiles.style.setProperty("--colonnes", String(colonnes)); // une propriété personnalisée ne passe pas par Object.assign
  vider(refs.detail, carteDetail("Carnet", "Listes", [plus], tuiles));
}

const estListeVirtuelleV2 = (l) => Boolean(l?.id && String(l.id).startsWith("liste-") && sait("listes-v1"));
const estArticleV2 = (l, e) => estListeVirtuelleV2(l) || Boolean(e?.id && String(e.id).startsWith("art-") && sait("listes-v1"));

function decouperMultiArticles(brut) {
  const viaGenre = articlesDe(brut);
  if (viaGenre.length > 1) return viaGenre;
  const morceaux = String(brut || "").split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  return morceaux.length ? morceaux : [String(brut || "").trim()].filter(Boolean);
}

function detailListe(id) {
  if (!donnees.listes) return vider(refs.detail, h("section", { class: "carte" }, squelette()));
  const l = donnees.listes.find((x) => x.id === id);
  if (!l) return vider(refs.detail, h("section", { class: "carte" }, vide("Liste introuvable", "Elle a peut-être été supprimée.")));
  const champ = h("input", { class: "champ", type: "text", placeholder: "Ajouter un ou plusieurs articles (ex. : basilic, mozzarella, pâtes)…", "aria-label": "Ajouter des articles (tomates, lait)" });
  const ajouter = async () => {
    const brut = champ.value.trim();
    if (!brut) return champ.focus();
    const textes = decouperMultiArticles(brut);
    const base = Math.max(-1, ...(l.elements || []).map((e) => e.ordre ?? -1)) + 1;
    const nouveaux = textes.map((t, i) => ({ id: nouvelId(), texte: t.slice(0, 300), fait: false, ordre: base + i }));
    try {
      let deja = [];
      let crees = nouveaux;
      if (estListeVirtuelleV2(l)) {
        const r = await ecrire("/api/listes/articles", { articles: textes.map((t) => t.slice(0, 200)), texte: textes.join(", "), liste: l.nom || "Courses" });
        deja = r?.dejaLa || [];
        crees = r?.ajoutes || r?.articles || [];
      } else {
        try {
          const r = await ecrire(`/api/listes/${seg(l.id)}/elements`, { elements: nouveaux });
          deja = r?.dejaLa || [];
          const ecartes = new Set(deja.map((x) => x.id));
          crees = nouveaux.filter((x) => !ecartes.has(x.id));
        } catch (err) {
          if (err?.statut === 404 && sait("listes-v1")) {
            const r = await ecrire("/api/listes/articles", { articles: textes.map((t) => t.slice(0, 200)), texte: textes.join(", "), liste: l.nom || "Courses" });
            deja = r?.dejaLa || [];
            crees = r?.ajoutes || r?.articles || [];
          } else {
            throw err;
          }
        }
      }
      champ.value = "";
      await recharger();
      refs.detail.querySelector(".projets-ajout-article input")?.focus();
      // Déjà à prendre : dit, pas recréé ; « Annuler » ne retire que les nouveaux.
      if (deja.length) dire(C.phraseDejaListe(deja.map((x) => x.texte)), { action: crees.length ? { libelle: "Annuler", faire: () => retirerArticles(l, crees) } : null });
    } catch (err) {
      direErreur(err, null, "Pas ajouté");
    }
  };
  champ.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ajouter(); } });
  const tri = (a, b) => (a.ordre ?? 0) - (b.ordre ?? 0);
  const aPrendre = (l.elements || []).filter((e) => !e.fait).sort(tri);
  const pris = (l.elements || []).filter((e) => e.fait).sort(tri);
  const virtuelle = estListeVirtuelleV2(l);
  vider(refs.detail, carteDetail("Liste", l.nom, [
    pris.length ? bouton(`Retirer les pris (${pris.length})`, { classe: "papier petit", onclick: (e) => occupe(e.currentTarget, () => retirerPris(l, pris)) }) : null,
    !virtuelle ? bouton("", { classe: "texte icone", icone: "crayon", etiquette: "Renommer la liste", titre: "Renommer", onclick: () => renommerListe(l) }) : null,
    !virtuelle ? bouton("", { classe: "texte icone", icone: "corbeille", etiquette: "Supprimer la liste", titre: "Supprimer", onclick: () => supprimerListe(l) }) : null],
    !(l.elements || []).length ? h("p", { class: "vide" }, "Rien dans cette liste. Écris en bas : « tomates, lait » en ajoute deux.") : null,
    aPrendre.length ? h("ul", { class: "liste" }, aPrendre.map((e) => ligneArticle(l, e))) : null,
    pris.length ? [titreSection("Pris", pris.length), h("ul", { class: "liste" }, pris.map((e) => ligneArticle(l, e)))] : null,
    h("div", { class: "ajout-ligne projets-ajout-article" }, icone("plus"), champ, bouton("Ajouter", { classe: "plein", onclick: (e) => occupe(e.currentTarget, ajouter) }))));
}

async function retirerArticles(l, articles) {
  try {
    for (const a of articles) {
      if (estArticleV2(l, a)) await supprimer(`/api/listes/articles/${seg(a.id)}`);
      else await supprimer(`/api/listes/${seg(l.id)}/elements/${seg(a.id)}`);
    }
  } catch (err) {
    direErreur(err, null, "Pas tout retiré");
  }
  recharger();
}
async function remettreArticles(l, articles, message) {
  try {
    if (estListeVirtuelleV2(l)) {
      await ecrire("/api/listes/articles", { articles: articles.map((e) => e.texte), texte: articles.map((e) => e.texte).join(", "), liste: l.nom || "Courses" });
    } else {
      for (const lot of C.lots(articles, 100)) await ecrire(`/api/listes/${seg(l.id)}/elements`, { elements: lot.map((e) => ({ id: e.id, texte: e.texte, fait: Boolean(e.fait), ordre: e.ordre ?? 0 })) });
    }
    if (message) dire(message, { genre: "succes" });
  } catch (err) {
    direErreur(err, () => remettreArticles(l, articles, message), "Pas remis");
  }
  recharger();
}
async function retirerPris(l, pris) {
  try {
    if (estListeVirtuelleV2(l)) {
      for (const x of pris) await supprimer(`/api/listes/articles/${seg(x.id)}`);
    } else {
      await ecrire(`/api/listes/${seg(l.id)}/retirer`, { ids: pris.map((x) => x.id) });
    }
    dire(C.phraseCochesRetires(pris.length), { genre: "succes", action: { libelle: "Annuler", faire: () => remettreArticles(l, pris) } });
    recharger();
  } catch (err) {
    direErreur(err, null, "Pas retirés");
  }
}

function ligneArticle(l, e) {
  const caseB = h("button", { type: "button", class: "case", role: "checkbox", "aria-checked": String(Boolean(e.fait)), "aria-label": e.fait ? `« ${e.texte} » : pris` : `Prendre « ${e.texte} »` });
  caseB.addEventListener("click", async () => {
    const fait = !e.fait;
    caseB.setAttribute("aria-checked", String(fait));
    try {
      if (estArticleV2(l, e)) {
        await api(`/api/listes/articles/${seg(e.id)}`, { methode: "PATCH", corps: { texte: e.texte, fait } });
      } else {
        await remplacer(`/api/listes/${seg(l.id)}/elements/${seg(e.id)}`, { texte: e.texte, fait, ordre: e.ordre ?? 0 });
      }
      e.fait = fait;
      dessinerDetail();
      dessinerMaitre();
    } catch (err) {
      caseB.setAttribute("aria-checked", String(e.fait));
      direErreur(err, null, "Pas coché");
    }
  });
  const retirer = (btn) => occupe(btn, async () => {
    try {
      if (estArticleV2(l, e)) {
        await supprimer(`/api/listes/articles/${seg(e.id)}`);
      } else {
        await supprimer(`/api/listes/${seg(l.id)}/elements/${seg(e.id)}`);
      }
      l.elements = l.elements.filter((x) => x.id !== e.id);
      dessinerDetail();
      dessinerMaitre();
      dire(`« ${e.texte} » retiré.`, { action: { libelle: "Annuler", faire: () => remettreArticles(l, [e]) } });
    } catch (err) {
      direErreur(err, null, "Pas retiré");
    }
  });
  const li = h("li", { class: `ligne${e.fait ? " faite" : ""}` }, caseB, h("div", { class: "corps" }, h("div", { class: "titre-ligne" }, e.texte)),
    bouton("", { classe: "texte icone", icone: "corbeille", etiquette: `Retirer « ${e.texte} »`, onclick: (ev) => retirer(ev.currentTarget) }));
  surMenu(li, () => [{ libelle: e.fait ? "Remettre à prendre" : "Pris", icone: "coche", faire: () => caseB.click() }, { libelle: "Retirer", icone: "corbeille", danger: true, faire: () => retirer(null) }], { titre: e.texte });
  return li;
}

async function nouvelleListe() {
  const nom = (await demanderTexte("Nouvelle liste", { etiquette: "Nom", libelle: "Créer", placeholder: "Courses, anniversaires…" }))?.trim().slice(0, 80);
  if (!nom) return;
  const id = nouvelId();
  try {
    await remplacer(`/api/listes/${seg(id)}`, { nom, ordre: Math.max(-1, ...(donnees.listes || []).map((l) => l.ordre ?? -1)) + 1 });
    await recharger();
    aller("liste", id);
  } catch (err) {
    direErreur(err, null, "Liste pas créée");
  }
}
async function renommerListe(l) {
  const nom = (await demanderTexte("Renommer la liste", { valeur: l.nom, libelle: "Renommer", etiquette: "Nom" }))?.trim().slice(0, 80);
  if (!nom || nom === l.nom) return;
  try {
    await remplacer(`/api/listes/${seg(l.id)}`, { nom, ordre: l.ordre ?? 0 });
    dire("Renommée.", { genre: "succes" });
    recharger();
  } catch (err) {
    direErreur(err, null, "Pas renommée");
  }
}
/** Supprime une liste ; « Annuler » la recrée (même identifiant) avec ses articles, par lots de 100. */
async function supprimerListe(l) {
  const n = (l.elements || []).length;
  if (!(await confirmer(`Supprimer la liste « ${l.nom} » ?`, { detail: `${n} article${n > 1 ? "s" : ""}. « Annuler » juste après.`, libelle: "Supprimer", danger: true }))) return;
  const garde = { ...l, elements: [...(l.elements || [])] };
  try {
    await supprimer(`/api/listes/${seg(l.id)}`);
  } catch (err) {
    direErreur(err, null, "Pas supprimée");
    return;
  }
  dire(`Liste « ${l.nom} » supprimée.`, { genre: "succes", action: { libelle: "Annuler", faire: () => recreerListe(garde) } });
  if (ouvert("liste", l.id)) aller("listes");
  recharger();
}
async function recreerListe(l) {
  try {
    await remplacer(`/api/listes/${seg(l.id)}`, { nom: l.nom, ordre: l.ordre ?? 0 });
  } catch (err) {
    direErreur(err, () => recreerListe(l), "Liste pas remise");
    return;
  }
  await remettreArticles(l, l.elements, `Liste « ${l.nom} » remise.`);
}

// --- Rappels : en retard, aujourd'hui, plus tard, sans date, faits ---
// Les gestes d'une ligne (cocher, « Quand ? », étiquettes, retirer) : vues/rappels.js.

function ouvrirTriRappels() {
  if (tri) return;
  // L'adresse « tri » ne reste pas dans l'historique : « Précédent » ne rouvre
  // pas le tri, ni l'analyse du modèle local (elle ne part qu'à l'ouverture voulue).
  if (ouvert("rappels", "tri")) {
    selection = { type: "rappels", id: null };
    history.replaceState(null, "", "#/projets/rappels");
  }
  tri = ouvrirTri({
    // Vue démontée (demonter remet `racine` à null avant de fermer) : rien à relire.
    apres: () => { if (racine) recharger(); },
    surFermeture: () => { tri = null; },
  });
}

function detailRappels(id) {
  if (id === "tri") queueMicrotask(ouvrirTriRappels);
  if (!donnees.rappels) return vider(refs.detail, h("section", { class: "carte" }, squelette()));
  const capable = sait("etiquettes-v1");
  // Le clic droit dans le champ garde le menu du navigateur (coller…), pas celui de la carte.
  const champ = h("input", { class: "champ", type: "text", placeholder: "Appeler le garage demain à 9h", "aria-label": "Nouveau rappel", oncontextmenu: (e) => e.stopPropagation() });
  const lu = h("p", { class: "aide", style: { marginTop: "6px", minHeight: "20px" } });
  champ.addEventListener("input", () => {
    const brut = champ.value.trim();
    const d = extraire(brut);
    lu.textContent = d ? `« ${C.texteNouveauRappel(brut)} », ${C.quandRappel(d.quand.getTime())}` : brut ? "Sans date : il restera dans « Sans date »." : "";
  });
  const ajouter = async () => {
    const brut = champ.value.trim();
    if (!brut) return champ.focus();
    const d = extraire(brut);
    try {
      const r = await ecrire("/api/rappels", { rappels: [{ id: nouvelId(), texte: C.texteNouveauRappel(brut) || brut.slice(0, 300), quand: d ? d.quand.getTime() : null }] });
      champ.value = "";
      lu.textContent = "";
      const deja = r?.dejaLa?.[0];
      if (deja) dire(`Déjà dans tes rappels : « ${donnees.rappels.find((x) => x.id === deja.existant)?.texte || deja.texte} ».`);
      else dire(d ? `Rappel : ${C.quandRappel(d.quand.getTime())}.` : "Rappel ajouté, sans date.", { genre: "succes" });
      await recharger();
      refs.detail.querySelector("input.champ")?.focus();
    } catch (err) {
      direErreur(err, null, "Rappel pas ajouté");
    }
  };
  champ.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ajouter(); } });
  const tous = donnees.rappels;
  const filtreActif = capable ? lireFiltreLocal() : new Set();
  const visibles = tous.filter((r) => C.garderRappel(r, filtreActif));
  const groupes = C.groupesRappels(visibles);
  const nTraiter = capable ? C.aTraiter(tous, donnees.etiquettes || []).length : 0;
  const nouveau = () => nouveauRappel({ apres: recharger, rappels: tous });
  const menu = () => [
    { libelle: "Nouveau rappel", icone: "plus", faire: nouveau },
    capable ? { libelle: filtreActif.size ? `Filtré (${filtreActif.size})…` : "Filtrer…", icone: "entonnoir", faire: () => ouvrirFiltreRappels({ surChangement: () => dessinerDetail() }) } : null,
    capable ? { libelle: "Organiser mes rappels…", icone: "plateauPlein", faire: ouvrirTriRappels } : null,
  ];
  const plus = bouton("", { classe: "texte icone", icone: "points", etiquette: "Ajouter, filtrer, organiser", titre: "Ajouter, filtrer, organiser" });
  plus.addEventListener("click", () => ouvrirMenu(plus, menu(), { titre: "Rappels" }));
  const section = (g) => [titreSection(g.titre, g.rappels.length, { danger: g.danger }), h("ul", { class: "liste" }, g.rappels.map(ligne))];
  const carte = carteDetail("Carnet", "Rappels", [
    capable ? boutonFiltre({ surChangement: () => dessinerDetail() }) : null,
    bouton("Nouveau rappel", { classe: "papier petit", icone: "plus", onclick: nouveau }),
    plus],
  h("div", { class: "ajout-ligne" }, champ, bouton("Ajouter", { classe: "plein", onclick: (e) => occupe(e.currentTarget, ajouter) })), lu,
  nTraiter ? ligneTriRappels(nTraiter, { ouvrir: ouvrirTriRappels }) : null,
  !tous.length ? h("p", { class: "vide" }, "Aucun rappel pour l'instant.") : null,
  tous.length && !visibles.length ? h("p", { class: "vide" }, C.phraseMasques(tous.length, { duJour: false })) : null,
  groupes.map(section));
  surMenu(carte, menu, { titre: "Rappels" });
  vider(refs.detail, carte);
}

const ligne = (r) => ligneRappel(r, { apres: recharger, nomEtiquette: (id) => donnees.etiquettes?.find((e) => e.id === id)?.nom || null });

// --- Catégories (étiquettes des tâches et des rappels) ---
function detailCategories() {
  if (!donnees.etiquettes) {
    if (!sait("etiquettes-v1")) return vider(refs.detail, h("section", { class: "carte" }, vide("Pas encore", "Ta tour n'a pas encore la mise à jour des catégories.")));
    return vider(refs.detail, h("section", { class: "carte" }, squelette()));
  }
  const champ = h("input", { class: "champ", type: "text", placeholder: "Voiture", "aria-label": "Nouvelle catégorie" });
  const ajouter = async () => {
    const nom = champ.value.trim();
    if (!nom) return champ.focus();
    try {
      await remplacer(`/api/etiquettes/${seg(nouvelId())}`, { nom: nom.slice(0, 40), ordre: Math.max(-1, ...donnees.etiquettes.map((e) => e.ordre ?? -1)) + 1 });
      champ.value = "";
      recharger();
    } catch (err) { direErreur(err, null, `L'étiquette « ${nom} » n'a pas été créée`); }
  };
  champ.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ajouter(); } });
  const renommer = async (et) => {
    const nom = (await demanderTexte("Renommer la catégorie", { valeur: et.nom, libelle: "Renommer" }))?.trim();
    if (!nom || nom === et.nom) return;
    try { await remplacer(`/api/etiquettes/${seg(et.id)}`, { nom: nom.slice(0, 40), ordre: et.ordre ?? 0 }); recharger(); } catch (err) { direErreur(err, null, "L'étiquette n'a pas été renommée"); }
  };
  const retirer = async (et) => {
    if (!(await confirmer(`Supprimer « ${et.nom} » ?`, { detail: "Les tâches et rappels la perdent ; ils restent.", libelle: "Supprimer", danger: true }))) return;
    try { await supprimer(`/api/etiquettes/${seg(et.id)}`); recharger(); } catch (err) { direErreur(err, null, "L'étiquette n'a pas été supprimée"); }
  };
  vider(refs.detail, carteDetail("Carnet", "Catégories", null,
    h("p", { class: "aide" }, "Pour ranger tâches et rappels (Voiture, Santé…). Motion ne les connaît pas : Remy les garde. Supprimer ne supprime aucun rappel."),
    h("div", { class: "ajout-ligne" }, champ, bouton("Ajouter", { classe: "plein", onclick: (e) => occupe(e.currentTarget, ajouter) })),
    donnees.etiquettes.length ? h("ul", { class: "liste", style: { marginTop: "12px" } }, donnees.etiquettes.map((et) => surMenu(h("li", { class: "ligne" },
      h("div", { class: "corps" }, h("div", { class: "titre-ligne" }, et.nom)),
      bouton("", { classe: "texte icone", icone: "crayon", etiquette: `Renommer « ${et.nom} »`, onclick: () => renommer(et) }),
      bouton("", { classe: "texte icone", icone: "corbeille", etiquette: `Supprimer « ${et.nom} »`, onclick: () => retirer(et) })),
    [{ libelle: "Renommer", icone: "crayon", faire: () => renommer(et) }, { libelle: "Supprimer", icone: "corbeille", danger: true, faire: () => retirer(et) }], { titre: et.nom })))
      : vide(null, "Pas encore de catégorie.")));
}

// --- Historique : ce qui a été écrit (par toi ou par Rémy), filtré, page par page, annulable ---

function confirmerAvec(question, { detail, libelle, garder }) {
  const f = feuille({
    titre: question,
    contenu: detail ? h("p", { class: "aide" }, detail) : null,
    pied: [bouton(garder, { classe: "papier", onclick: () => f.fermer(false) }), bouton(libelle, { classe: "plein", onclick: () => f.fermer(true) })],
  });
  f.el.querySelector(".feuille-pied .btn:last-child")?.focus();
  return f.fini.then((v) => v === true);
}

async function chargerHistorique() {
  const n = ++hist.lecture;
  hist.chargement = true;
  hist.erreur = null;
  dessinerHistorique();
  try {
    const r = await api(C.cheminHistorique({ filtre: sait("historique-v2") ? hist.filtre : "tout" }));
    if (n !== hist.lecture) return; // un filtre quitté entre-temps
    hist.entrees = r?.entrees || [];
    hist.suite = sait("historique-v2") ? r?.suite ?? null : null;
  } catch (err) {
    if (n !== hist.lecture) return;
    hist.erreur = err;
  }
  hist.chargement = false;
  dessinerHistorique();
}

async function plusAncien(btn) {
  if (!hist.suite) return;
  const n = hist.lecture;
  btn.querySelector(".lib").textContent = "Lecture…";
  await occupe(btn, async () => {
    try {
      const r = await api(C.cheminHistorique({ filtre: hist.filtre, avant: hist.suite }));
      if (n !== hist.lecture) return;
      hist.entrees = C.ajouterPage(hist.entrees, r?.entrees);
      hist.suite = r?.suite ?? null;
    } catch (err) {
      if (err.nature !== "auth") dire(`Plus ancien illisible : ${texteErreur(err)}`, { genre: "erreur" });
    }
  });
  dessinerHistorique();
}

async function annulerEntree(e, btn) {
  if (!(await confirmerAvec("Annuler cette action ?", { detail: C.detailAnnulation(e.source), libelle: "Annuler l'action", garder: "Garder" }))) return;
  await occupe(btn, async () => {
    try {
      const r = await ecrire(e.source === "agenda" ? "/api/google/undo" : "/api/motion/undo", { id: e.id }, { delai: 60000 });
      dire(C.phraseAnnulation(e.source, r?.ok), { genre: r?.ok === false ? "erreur" : "succes" });
      // Une tâche cochée d'ici et défaite ici : elle quitte « Cochées tout à
      // l'heure » et revient ouverte sur Aujourd'hui (contre-relecture du 30/10, tour 2).
      if (e.source !== "agenda") oublierCocheeAnnulee(e.id);
    } catch (err) {
      // « Déjà annulé » (409) : c'est fait.
      if (err.statut === 409) {
        dire("Annulé.", { genre: "succes" });
        if (e.source !== "agenda") oublierCocheeAnnulee(e.id);
      } else if (err.nature !== "auth") dire(`Impossible d'annuler : ${texteErreur(err).replace(/\.$/, "")}.`, { genre: "erreur" });
    }
  });
  chargerHistorique();
}

function ligneHistorique(e) {
  return h("li", { class: "ligne projets-entree" },
    h("div", { class: "corps" },
      h("div", { class: "projets-entree-tete" }, h("span", { class: "mono" }, heure(e.ts)), h("span", { class: "origine" }, e.origine || ""), icone(e.source === "agenda" ? "agenda" : "liste")),
      (e.elements?.length ? e.elements : [{ action: e.resume || "Écriture", objet: "—" }]).map((x) => h("div", { class: `projets-element${x.erreur ? " erreur" : ""}${x.action === "Déjà là" ? " deja" : ""}${e.annule ? " annulee" : ""}` },
        h("div", { class: "quoi" }, `${x.action} · « ${x.objet} »`),
        (x.changements || []).map((c) => h("div", { class: "mono changement" }, c)),
        x.erreur ? h("div", { class: "aide" }, x.erreur) : null)),
      e.annule ? h("div", { class: "projets-annulee" }, "Annulée") : null),
    !e.annule && e.annulable ? bouton("Annuler", { classe: "papier petit", onclick: (ev) => annulerEntree(e, ev.currentTarget) }) : null);
}

function dessinerHistorique() {
  if (selection?.type !== "historique" || !hist) return;
  const v2 = sait("historique-v2");
  const filtres = v2 ? h("div", { class: "rangee serree projets-filtres", role: "group", "aria-label": "Filtrer l'historique" },
    C.FILTRES_HISTORIQUE.map((f) => h("button", { type: "button", class: "puce", "aria-pressed": String(hist.filtre === f.id), onclick: () => {
      if (hist.filtre === f.id) return;
      hist.filtre = f.id;
      hist.entrees = [];
      hist.suite = null;
      chargerHistorique();
    } }, f.titre))) : null;
  let corps;
  if (!hist.entrees.length) {
    if (hist.chargement) corps = h("div", { class: "projets-lecture" }, h("p", { class: "aide" }, "Lecture du journal…"), squelette([0.8, 0.6, 0.7]));
    else if (hist.erreur) corps = blocErreur(hist.erreur, chargerHistorique);
    else corps = vide(null, C.videHistorique(hist.filtre));
  } else {
    corps = C.groupesHistorique(hist.entrees).map((g) => [titreSection(g.titre), h("ul", { class: "liste" }, g.entrees.map(ligneHistorique))]);
  }
  const suite = hist.suite && hist.entrees.length ? h("button", { type: "button", class: "btn texte large projets-plus-ancien", onclick: (e) => plusAncien(e.currentTarget) }, h("span", { class: "lib" }, "Plus ancien")) : null;
  vider(refs.detail, carteDetail(enModeRemy() ? "Ce qui a été écrit dans ton planning et ton agenda" : "Ce qui a été écrit dans Motion et l'agenda", "Historique", null, filtres, corps, suite));
}

// --- Ce que Rémy a compris (verrou-v1) ---
// Par l'arbre : ce que Rémy tient pour vrai sur tes projets et d'où ça vient —
// ce que tu as confirmé, ce que tu as écrit, ce qu'il propose (et de quoi il le
// tire), ce que sa mémoire en dit, tes priorités. Servi par GET /api/compris,
// que la tour refuse (423) sans mot de passe ressaisi récemment.

let compris = null; // { etat, donnees } : la dernière lecture, pour redessiner après un geste
async function detailCompris() {
  if (!sait("verrou-v1")) return vider(refs.detail, h("section", { class: "carte" }, retourMobile(), vide("Pas encore sur ta tour", "Mets la tour à jour pour voir ce que Rémy a compris, derrière un verrou.")));
  vider(refs.detail, h("section", { class: "carte" }, squelette([0.6, 0.9, 0.7, 0.8])));
  const [lu, etat] = await Promise.all([api("/api/compris", { delai: 25000 }).then((d) => ({ d }), (err) => ({ err })), etatVerrou()]);
  if (selection?.type !== "compris") return;
  if (lu.err) {
    if (lu.err.nature === "auth") return;
    if (lu.err.statut === 423) {
      compris = null;
      return vider(refs.detail, h("div", null, retourMobile(), carteVerrou(etat, { ouvert: () => detailCompris() })));
    }
    return vider(refs.detail, h("section", { class: "carte" }, retourMobile(), blocErreur(lu.err, () => detailCompris())));
  }
  compris = { etat: lu.d.verrou || etat, donnees: lu.d };
  dessinerCompris();
}

function dessinerCompris() {
  if (!compris || selection?.type !== "compris") return;
  const { donnees: d, etat } = compris;
  const parNoeud = new Map((d.noeuds || []).map((x) => [x.noeud, x]));
  const maj = (vue) => {
    const i = d.noeuds.findIndex((x) => x.noeud === vue.noeud);
    if (i >= 0) d.noeuds[i] = { ...d.noeuds[i], ...vue };
    oublierArbre();
    chargerArbre({ frais: true });
    dessinerCompris();
  };
  const prio = d.priorites || {};
  const blocNoeud = (x) => {
    const pq = AR.valeur(x, "pourquoi");
    const pt = AR.valeur(x, "point");
    const aConfirmer = AR.CHAMPS.filter((c) => x.propositions?.[c]);
    return h("li", { class: "compris-noeud", style: { "--niveau": String(x.niveau || 0) } },
      h("div", { class: "compris-noeud-tete" },
        h("a", { href: AR.hrefNoeud(x.noeud), class: "compris-nom" }, icone(x.type === "motion" ? "pile" : "dossier"), h("span", null, x.nom)),
        pastilleEl(AR.pastille(x), { court: true }),
        x.priorite?.rang ? h("span", { class: "pastille discrete" }, `priorité n°${x.priorite.rang}`) : null),
      h("dl", { class: "compris-faits" },
        pq ? [h("dt", null, "Pourquoi"), h("dd", null, h("span", { class: pq.origine === "deduit" ? "deduit" : "" }, pq.texte), h("small", null, AR.origine(pq)))] : null,
        pt ? [h("dt", null, "Où on en est"), h("dd", null, h("span", { class: pt.origine === "deduit" ? "deduit" : "" }, pt.texte), h("small", null, AR.origine(pt)))] : null,
        (x.memoire || []).length ? [h("dt", null, "Sa mémoire"), h("dd", null, (x.memoire || []).map((m) => h("p", { class: "compris-memoire" }, `« ${m.texte} »`, h("small", null, m.section ? ` — section « ${m.section} »` : ""))))] : null,
        x.conversations?.length ? [h("dt", null, "Conversations"), h("dd", null, x.conversations.slice(0, 3).map((c) => h("a", { class: "puce", href: `#/remy/${encodeURIComponent(c.id)}` }, h("span", null, c.titre))))] : null,
        !pq && !pt && !(x.memoire || []).length ? [h("dt", null, "—"), h("dd", { class: "aide" }, "Rémy n'en sait rien de plus que son nom.")] : null),
      aConfirmer.length ? h("details", { class: "compris-a-confirmer" }, h("summary", null, `${aConfirmer.length} proposition${aConfirmer.length > 1 ? "s" : ""} à confirmer`),
        aConfirmer.map((c) => champFiche(x, c, { apres: maj }))) : null);
  };
  const noeuds = d.noeuds || [];
  const confirmes = noeuds.reduce((n, x) => n + AR.CHAMPS.filter((c) => x.fiche?.[c]?.origine === "confirme").length, 0);
  const ecrits = noeuds.reduce((n, x) => n + AR.CHAMPS.filter((c) => x.fiche?.[c]?.origine === "ecrit").length, 0);
  const proposes = noeuds.reduce((n, x) => n + Object.keys(x.propositions || {}).length, 0);
  vider(refs.detail, carteDetail("Derrière le verrou", "Ce que Rémy a compris",
    null,
    barreVerrou(etat, { ferme: () => detailCompris() }),
    h("p", { class: "aide-carte compris-intro" }, "Ce que Rémy tient pour vrai sur tes projets, et d'où ça vient. Trois sortes : ce que tu as ", h("strong", null, "confirmé"), ` (${confirmes}), ce que tu as `, h("strong", null, "écrit"), ` (${ecrits}), et ce qu'il `, h("strong", null, "propose"), ` (${proposes}), toujours avec sa source. Seul ce que tu confirmes ou écris lui sert comme un fait.`),
    titreSection("Tes priorités, dans l'ordre", (prio.classees || []).length),
    (prio.classees || []).length ? h("ol", { class: "compris-priorites" }, prio.classees.map((p) => h("li", null, h("strong", null, p.titre), p.projetNom ? h("span", { class: "aide" }, ` — projet « ${p.projetNom} »`) : null, p.pourquoi ? h("p", { class: "aide" }, `Pourquoi : ${p.pourquoi}`) : null)))
      : h("p", { class: "aide" }, "Aucune priorité confirmée : Réglages › Ce qui compte, Rémy t'en propose un classement."),
    (prio.ecrites || []).length ? h("p", { class: "aide" }, `Écrites mais pas encore confirmées : ${prio.ecrites.map((p) => `« ${p.titre} »`).join(", ")}.`) : null,
    titreSection("Projet par projet", noeuds.length),
    noeuds.length ? h("ul", { class: "compris-arbre" }, noeuds.map(blocNoeud)) : vide(null, "Pas encore de projet ni de dossier."),
    titreSection("Sa mémoire"),
    h("p", { class: "aide" }, d.memoire?.vide ? "La mémoire de Rémy est vide." : `${d.memoire?.lignesUtilisees || 0} ligne${(d.memoire?.lignesUtilisees || 0) > 1 ? "s" : ""} de sa mémoire parle${(d.memoire?.lignesUtilisees || 0) > 1 ? "nt" : ""} de tes projets${d.memoire?.majA ? ` (mise à jour ${AR.age(d.memoire.majA)})` : ""}. `, h("a", { href: "#/reglages/memoire" }, "La lire ou la corriger"), "."),
    titreSection("Ce qu'il ne sait pas déduire"),
    h("p", { class: "aide" }, d.limites || ""),
    d.motion === "erreur" ? h("p", { class: "aide" }, "Motion n'a pas répondu : les déductions tirées des tâches manquent pour l'instant.") : null));
}

function detailHistorique() {
  if (!sait("historique-v1") && !sait("historique-v2")) return vider(refs.detail, h("section", { class: "carte" }, vide("Pas encore", "Ta tour n'a pas encore la mise à jour de l'historique.")));
  if (!hist) {
    hist = { filtre: "tout", entrees: [], suite: null, lecture: 0, chargement: true, erreur: null };
    chargerHistorique();
    return;
  }
  dessinerHistorique();
}

// --- Projets phares (~3 actifs max), Incubateur & Courses rapides ---

function ideesIncubateurUnifiees() {
  if (Array.isArray(donnees.incubateur)) {
    return donnees.incubateur.filter((x) => !x.promue && !x.archivee);
  }
  const ideesDossier = (donnees.dossiers || []).find((d) => d.id === "idees");
  return (ideesDossier?.notes || []).filter((n) => !n.fait).map((n) => ({
    id: n.id,
    titre: n.texte,
    creeA: n.creeA || null,
    source: "dossier-idees",
  }));
}

function projetsPharesActifs() {
  const tous = (donnees.projets?.projets || []).filter((p) => !p.fini && (p.ouvertes > 0 || (p.liste || []).length > 0));
  return tous;
}

function dessinerPhares() {
  if (!refs.phares) return;
  const actifs = projetsPharesActifs();
  if (!actifs.length && !donnees.dashboard?.systeme?.projetsActifsCount) {
    vider(refs.phares);
    return;
  }
  const totalActifs = donnees.dashboard?.systeme?.projetsActifsCount ?? actifs.length;
  const disperse = Boolean(donnees.dashboard?.systeme?.alerteDispersion || totalActifs > 3);
  const points = [0, 1, 2].map((i) => h("span", { class: i < Math.min(3, totalActifs) ? "actif" : "" }));
  if (totalActifs > 3) points.push(h("span", { class: "trop", title: `${totalActifs} projets actifs (> 3)` }));

  vider(refs.phares, h("section", { class: "banniere-phares", "aria-label": "Cap des 3 projets phares" },
    h("div", { class: "phares-compteur" },
      h("div", { class: "phares-points", "aria-hidden": "true" }, points),
      h("div", null,
        h("strong", { style: { display: "block", fontSize: "15px" } },
          disperse
            ? `${totalActifs} projets actifs en parallèle · Attention dispersée`
            : `${totalActifs} projet${totalActifs > 1 ? "s" : ""} phare${totalActifs > 1 ? "s" : ""} en mouvement (cap idéal : ≤ 3)`),
        h("span", { class: "aide" },
          disperse
            ? "Au-delà de 3 projets de front, tout avance au ralenti. Mets les pistes secondaires au chaud dans l'Incubateur."
            : "Trois chantiers phares maximum protègent ton énergie profonde et tes soirées."))),
    h("div", { class: "rangee" },
      bouton("Ouvrir l'Incubateur", { classe: disperse ? "signal petit" : "papier petit", icone: "incubateur", onclick: () => aller("incubateur") }),
      bouton("Voir dans le Studio", { classe: "texte petit", icone: "studio", onclick: () => ctx.aller("plan") })),
    actifs.length ? h("div", { class: "phares-grille" }, actifs.slice(0, 4).map((p, idx) => {
      const dom = infoDomaine(p.nom);
      const coul = dom ? dom.couleur : couleurProjet(p.nom);
      return h("a", { class: "carte-phare", href: `#/projets/motion/${encodeURIComponent(p.id)}` },
        h("div", { class: "rangee", style: { justifyContent: "space-between", width: "100%" } },
          h("span", { class: "puce-domaine", style: { "--domaine-couleur": coul, "--domaine-fond": `color-mix(in srgb, ${coul} 13%, transparent)` } },
            icone(dom ? dom.icone : "cible"), dom ? dom.court : `Phare #${idx + 1}`),
          idx >= 3 ? h("span", { class: "risque" }, "À mettre en pause ?") : null),
        h("strong", { style: { fontSize: "15.5px", color: "var(--encre)" } }, p.nom),
        h("span", { class: "aide" }, C.detailProjet(p)));
    })) : null));
}

async function deposerIdeeIncubateur(texte, projet = null) {
  const propre = String(texte || "").trim();
  if (!propre) return;
  if (sait("incubateur-v1")) {
    const cree = await ecrire("/api/incubateur", { titre: propre, texte: propre, projet });
    await recharger();
    const idCree = cree?.element?.id || cree?.id || cree?.idee?.id;
    dire(`« ${propre} » déposée dans l'Incubateur.`, {
      genre: "succes",
      action: idCree ? {
        libelle: "Annuler",
        faire: async () => {
          await supprimer(`/api/incubateur/${seg(idCree)}`).catch(() => null);
          await recharger();
        },
      } : null,
    });
    return;
  }
  const idNote = nouvelId();
  await ecrire("/api/dossiers/idees/notes", { id: idNote, texte: propre });
  await recharger();
  dire(`« ${propre} » gardée dans Idées.`, {
    genre: "succes",
    action: {
      libelle: "Annuler",
      faire: async () => {
        await supprimer(`/api/dossiers/idees/notes/${seg(idNote)}`).catch(() => null);
        await recharger();
      },
    },
  });
}

function detailIncubateur() {
  const idees = ideesIncubateurUnifiees();
  const chIdee = h("input", {
    class: "champ",
    type: "text",
    placeholder: "Une idée de projet, une piste produit, un morceau… (zéro échéance, zéro bruit dans l'agenda)",
    "aria-label": "Nouvelle idée pour l'Incubateur",
  });
  const soumettre = async (btn) => {
    const txt = chIdee.value.trim();
    if (!txt) return chIdee.focus();
    await occupe(btn, async () => {
      await deposerIdeeIncubateur(txt);
      chIdee.value = "";
    }).catch((err) => direErreur(err, null, "Idée pas enregistrée"));
  };
  chIdee.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      soumettre(null);
    }
  });

  const promouvoir = (idee, btn) => occupe(btn, async () => {
    if (sait("incubateur-v1") && idee.source !== "dossier-idees") {
      await ecrire(`/api/incubateur/${seg(idee.id)}/promouvoir`, {});
    } else {
      await ecrire("/api/motion/apply", {
        actions: [{ type: "creer", nom: idee.titre || idee.texte, duree: 45 }],
        resume: "Promue depuis l'Incubateur",
      });
      if (idee.source === "dossier-idees") {
        await remplacer(`/api/dossiers/idees/notes/${seg(idee.id)}`, { texte: idee.titre, fait: true }).catch(() => null);
      }
    }
    await recharger();
    dire(`« ${idee.titre || idee.texte} » promue en tâche active !`, { genre: "succes" });
  }).catch((err) => direErreur(err, null, "Promotion impossible"));

  const ecarter = (idee, btn) => occupe(btn, async () => {
    const sauvegarde = { titre: idee.titre || idee.texte, projet: idee.projet || null };
    if (sait("incubateur-v1") && idee.source !== "dossier-idees") {
      await supprimer(`/api/incubateur/${seg(idee.id)}`);
    } else {
      await supprimer(`/api/dossiers/idees/notes/${seg(idee.id)}`);
    }
    await recharger();
    dire(`« ${sauvegarde.titre} » retirée de l'Incubateur.`, {
      action: {
        libelle: "Annuler",
        faire: () => deposerIdeeIncubateur(sauvegarde.titre, sauvegarde.projet),
      },
    });
  }).catch((err) => direErreur(err, null, "Suppression impossible"));

  vider(refs.detail, carteDetail("Maturation calme", "Incubateur d'idées", [
    bouton("Revue avec Rémy", {
      classe: "papier petit",
      icone: "remy",
      onclick: () => {
        local.ecrire("remy-question", { texte: "Faisons le tri de mon Incubateur : quelle idée mérite de passer en projet phare maintenant, et lesquelles garder pour plus tard ?", a: Date.now() });
        ctx.aller("remy/nouvelle");
      },
    }),
  ],
  h("p", { class: "aide" }, "Toutes les envies et pistes qui méritent de mûrir sans encombrer ta semaine ni tes 3 projets phares. Quand l'une d'elles devient évidente, promeus-la en un clic."),
  h("div", { class: "ajout-ligne", style: { marginTop: "12px" } },
    icone("incubateur"),
    chIdee,
    bouton("Incuber", { classe: "plein", icone: "plus", onclick: (ev) => soumettre(ev.currentTarget) })),
  idees.length
    ? h("div", { class: "incubateur-grille" }, idees.map((idObj) => {
        const titreIdee = idObj.titre || idObj.texte || "Idée";
        const dom = infoDomaine(idObj.projet || titreIdee);
        return h("article", { class: "carte-idee-incubateur" },
          dom ? h("span", { class: "puce-domaine", style: { "--domaine-couleur": dom.couleur, "--domaine-fond": dom.fond, alignSelf: "flex-start" } }, icone(dom.icone), dom.court) : null,
          h("div", { class: "idee-texte" }, titreIdee),
          idObj.note ? h("p", { class: "aide" }, idObj.note) : null,
          h("div", { class: "rangee", style: { flexWrap: "wrap", gap: "6px", marginTop: "4px" } },
            bouton("Promouvoir en tâche", { classe: "signal petit", icone: "eclair", onclick: (ev) => promouvoir(idObj, ev.currentTarget) }),
            bouton("Creuser", {
              classe: "papier petit",
              icone: "remy",
              onclick: () => {
                local.ecrire("remy-question", { texte: `Aide-moi à découper cette idée de l'Incubateur en un premier livrable simple : « ${titreIdee} ».`, a: Date.now() });
                ctx.aller("remy/nouvelle");
              },
            }),
            bouton("Écarter", { classe: "texte petit", icone: "corbeille", onclick: (ev) => ecarter(idObj, ev.currentTarget) })));
      }))
    : vide("Incubateur paisible", "Dépose ici toute idée qui te traverse l'esprit : ton agenda reste limpide, rien ne se perd.")));
}

function vueEnsembleProjets() {
  const idees = ideesIncubateurUnifiees();
  const listes = donnees.listes || [];
  const listeCourses = listes.find((l) => /course|achat|epicerie/i.test(l.nom)) || listes[0] || null;

  const chCourses = h("input", {
    class: "champ",
    type: "text",
    placeholder: "Ex. : café en grains, avoine, cordes guitare… (séparés par des virgules)",
    "aria-label": "Ajout rapide aux courses ou checklists",
  });
  const ajouterCoursesRapide = async (btn) => {
    const brut = chCourses.value.trim();
    if (!brut) return chCourses.focus();
    await occupe(btn, async () => {
      if (sait("listes-v1")) {
        await ecrire("/api/listes/articles", { texte: brut, liste: listeCourses?.nom || "Courses" });
      } else {
        let cible = listeCourses;
        if (!cible) {
          const idL = nouvelId();
          await remplacer(`/api/listes/${seg(idL)}`, { nom: "Courses", ordre: 0 });
          cible = { id: idL, nom: "Courses", elements: [] };
        }
        const morceaux = articlesDe(brut);
        const nouveaux = (morceaux.length ? morceaux : [brut]).map((t, i) => ({ id: nouvelId(), texte: t.slice(0, 300), fait: false, ordre: i }));
        await ecrire(`/api/listes/${seg(cible.id)}/elements`, { elements: nouveaux });
      }
      chCourses.value = "";
      await recharger();
      dire("Ajouté aux courses sans polluer l'agenda.", { genre: "succes" });
    }).catch((err) => direErreur(err, null, "Pas ajouté"));
  };
  chCourses.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      ajouterCoursesRapide(null);
    }
  });

  return h("section", { class: "carte" },
    h("div", { class: "entete-ecran", style: { marginBottom: "12px" } },
      h("div", { class: "titres" },
        h("div", { class: "sur-titre" }, "Vue d'ensemble"),
        h("h2", { class: "titre-ecran", style: { fontSize: "26px" } }, "Checklists rapides & Incubateur")),
      h("div", { class: "actions-entete" },
        bouton("Ouvrir l'Incubateur", { classe: "papier petit", icone: "incubateur", onclick: () => aller("incubateur") }),
        bouton("Toutes les listes", { classe: "papier petit", icone: "liste", onclick: () => aller("listes") }))),
    h("p", { class: "aide" }, "Choisis un projet à gauche pour voir ses sous-projets et ses tâches, ou utilise l'ajout éclair ci-dessous pour vider ta tête."),
    titreSection(listeCourses ? `Ajout éclair · ${listeCourses.nom}` : "Ajout éclair · Courses & Checklists", listeCourses?.elements?.filter((x) => !x.fait).length || null),
    h("div", { class: "ajout-ligne", style: { marginBottom: "18px" } },
      icone("chariot"),
      chCourses,
      bouton("Ajouter", { classe: "plein", onclick: (ev) => ajouterCoursesRapide(ev.currentTarget) })),
    listeCourses && (listeCourses.elements || []).some((x) => !x.fait)
      ? h("div", { class: "rangee", style: { flexWrap: "wrap", gap: "6px", marginBottom: "18px" } },
          (listeCourses.elements || []).filter((x) => !x.fait).slice(0, 8).map((art) =>
            h("a", { class: "puce", href: `#/projets/liste/${encodeURIComponent(listeCourses.id)}` }, art.texte)))
      : null,
    titreSection("Dernières idées dans l'Incubateur", idees.length),
    idees.length
      ? h("div", { class: "incubateur-grille" }, idees.slice(0, 4).map((idObj) =>
          h("div", { class: "carte-idee-incubateur" },
            h("div", { class: "idee-texte" }, idObj.titre || idObj.texte),
            h("div", { class: "rangee" },
              bouton("Ouvrir dans l'Incubateur", { classe: "papier petit", icone: "incubateur", onclick: () => aller("incubateur") })))))
      : h("p", { class: "aide" }, "Aucune idée en attente dans l'Incubateur."));
}
