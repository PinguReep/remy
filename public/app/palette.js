// La palette de commandes universelle (Ctrl+K / Cmd+K) : aller à une vue,
// piloter le Studio, lancer un Premier domino 5 min ou Mode Focus, soulager la
// semaine, créer tâche/RDV/course/idée, chercher dans les conversations,
// l'Incubateur, les listes, les dossiers et les réglages. ↑ ↓ pour choisir,
// Entrée pour lancer, Échap pour fermer. Rien n'est envoyé à la tour en tapant.
import { api, sait } from "./api.js";
import { h, vider, icone, appliquerTheme, local, ctrl, annulerDerniereAction, dire, quand, dateCourte } from "./ui.js";

const ORDRE = ["Aller à", "Actions", "Tâches", "Incubateur", "Listes", "Dossiers", "Conversations", "Réglages"];
const plier = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function versMsSimple(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) return v > 0 && v < 1e11 ? v * 1000 : v;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

/**
 * Construit les entrées de palette pour toutes les tâches actives connues
 * (`/api/plan`, `/api/dashboard`, `/api/projets`), permettant d'ouvrir leur
 * fiche dans le Studio ou de lancer un Focus / Domino 5 min en 1 Entrée.
 */
export function lignesTachesActives({ plan = null, dashboard = null, projets = null, contexte } = {}) {
  const parId = new Map();
  const enregistrer = (brut, projetDefaut = null) => {
    if (!brut || typeof brut !== "object") return;
    if (brut.type === "rdv" || brut.type === "evenement" || brut.fait === true) return;
    const id = String(brut.tacheId ?? brut.id ?? "").trim();
    if (!id) return;
    const titre = String(brut.titre || brut.nom || "").trim();
    if (!titre) return;
    const projetBrut = brut.projet ?? brut.project ?? projetDefaut;
    const projet = typeof projetBrut === "object" ? (projetBrut?.name || projetBrut?.nom || null) : (projetBrut || null);
    const premierChunk = Array.isArray(brut.chunks) && brut.chunks.length ? brut.chunks[0] : (Array.isArray(brut.morceaux) && brut.morceaux.length ? brut.morceaux[0] : null);
    const debut = versMsSimple(premierChunk?.scheduledStart ?? premierChunk?.debut ?? brut.debut ?? brut.scheduledStart);
    const echeance = versMsSimple(brut.echeance ?? brut.deadline);
    const duree = Number(brut.duree ?? brut.dureeMin ?? brut.duration ?? 0) || null;
    const horaire = brut.horaire ?? brut.horaireId ?? null;

    const ex = parId.get(id);
    if (!ex) {
      parId.set(id, { id, titre, projet, debut, echeance, duree, horaire });
    } else {
      if (!ex.projet && projet) ex.projet = projet;
      if (ex.debut == null && debut != null) ex.debut = debut;
      if (ex.echeance == null && echeance != null) ex.echeance = echeance;
      if (!ex.duree && duree) ex.duree = duree;
      if (!ex.horaire && horaire) ex.horaire = horaire;
    }
  };

  for (const p of plan?.placements || []) enregistrer(p);
  for (const np of plan?.nonPlacees || []) enregistrer(np);
  for (const t of dashboard?.taches?.aujourdHui || []) enregistrer(t);
  for (const t of dashboard?.taches?.aVenir || []) enregistrer(t);
  for (const t of dashboard?.taches?.aFaire || []) enregistrer(t);
  for (const it of dashboard?.journee?.items || []) enregistrer(it);
  for (const af of dashboard?.journee?.aFaire || []) enregistrer(af);
  for (const rt of dashboard?.journee?.retard?.items || []) enregistrer(rt);
  for (const pr of projets?.projets || []) {
    for (const t of pr.liste || []) enregistrer(t, pr.nom);
  }

  const out = [];
  for (const t of parId.values()) {
    const repereTemps = t.debut != null
      ? quand(t.debut)
      : (t.echeance != null ? `éch. ${dateCourte(t.echeance)}` : "Sans créneau");
    const detailStudio = [t.projet, repereTemps].filter(Boolean).join(" · ");
    const lancerDomino = () => import("./vues/focus.js").then((m) => m.ouvrirFocus({
      tache: { id: t.id, titre: t.titre, projet: t.projet, horaire: t.horaire, duree: t.duree || 25 },
      mode: "domino5",
    }));
    out.push({
      groupe: "Tâches",
      titre: t.titre,
      icone: "coche",
      detail: detailStudio || "Studio",
      mots: `${t.projet || ""} ${t.horaire || ""} tache studio planning inspecter`,
      faire: () => contexte?.aller?.(`plan/tache/${encodeURIComponent(t.id)}`),
      faireSecondaire: lancerDomino,
    });
    out.push({
      groupe: "Tâches",
      titre: `Focus 5 min · ${t.titre}`,
      icone: "domino",
      detail: [t.projet, t.duree ? `${Math.round(t.duree)} min` : "Domino 5 min"].filter(Boolean).join(" · "),
      mots: `${t.projet || ""} ${t.horaire || ""} focus domino 5 min demarrer concentration`,
      penaliteTri: 0.5,
      faire: lancerDomino,
    });
  }
  return out;
}

export async function ouvrir({ contexte, vues, vueCourante }) {
  if (document.querySelector("dialog.palette")) return;
  const champ = h("input", {
    class: "champ",
    type: "text",
    placeholder: "Chercher une tâche, Focus 5 min, soulager la semaine, noter, un fil ou un réglage…",
    "aria-label": "Commande",
    role: "combobox",
    "aria-expanded": "true",
    "aria-controls": "palette-liste",
    autocomplete: "off",
  });
  const liste = h("ul", { class: "palette-liste", id: "palette-liste", role: "listbox" });
  const pied = h("div", {
    class: "aide",
    style: { padding: "8px 16px", borderTop: "1px solid var(--filet)", display: "flex", justifyContent: "space-between", fontSize: "12px" },
  },
  h("span", null, "↑↓ naviguer · Entrée exécuter · Maj+Entrée Focus 5 min · Échap fermer"),
  h("span", { style: { fontFamily: "var(--mono)" } }, `${ctrl}+K`));
  const d = h("dialog", { class: "feuille palette", "aria-label": "Palette de commandes" }, h("div", { class: "palette-champ" }, champ), liste, pied);
  document.body.append(d);
  d.showModal();
  champ.focus();
  const fermer = () => {
    if (d.open) d.close();
    d.remove();
  };
  d.addEventListener("close", () => d.remove());
  d.addEventListener("click", (e) => {
    if (e.target === d) fermer();
  });

  const aller = (r) => () => contexte.aller(r);
  const base = lignesDeBase({ contexte, vues, vueCourante });
  // Une souris immobile ne vole pas le choix du clavier : le navigateur
  // envoie un mousemove quand la liste se redessine sous le pointeur.
  let pointeur = null;
  const vraiMouvement = (ev) => {
    const avant = pointeur;
    pointeur = `${ev.screenX},${ev.screenY}`;
    return avant !== null && avant !== pointeur;
  };
  let elements = [...base];
  let choisi = 0;
  let affiches = [];
  // Le groupe Réglages : le même classement que la recherche de Réglages
  // (rechercherReglages : accents, ordre des mots, fautes de frappe), limité
  // à ce que la tour propose (indexVisible).
  let reglagesModule = null;

  const dessiner = () => {
    affiches = filtrer(elements, champ.value);
    if (plier(champ.value.trim()) && reglagesModule?.rechercherReglages) {
      affiches.push(...reglagesModule.rechercherReglages(champ.value, contexte).slice(0, 8)
        .map((r) => ({ groupe: "Réglages", titre: r.titre, icone: "reglages", detail: r.chemin === "Réglages" ? null : r.chemin.replace(/^Réglages › /, ""), faire: r.faire })));
    }
    choisi = Math.min(choisi, Math.max(0, affiches.length - 1));
    if (!affiches.length) {
      vider(liste, h("li", { class: "palette-vide" }, `Rien pour « ${champ.value} ». Entrée : noter ce texte directement.`));
      return;
    }
    let groupe = null;
    vider(liste, affiches.flatMap((e, i) => {
      const lignes = [];
      if (e.groupe !== groupe) {
        groupe = e.groupe;
        lignes.push(h("li", { class: "palette-groupe", role: "presentation" }, groupe));
      }
      lignes.push(h("li", {
        class: "palette-item",
        role: "option",
        id: `palette-${i}`,
        "aria-selected": String(i === choisi),
        onclick: () => lancer(i),
        onmousemove: (ev) => { if (vraiMouvement(ev) && choisi !== i) { choisi = i; majChoix(); } },
      },
      icone(e.icone || "fleche"),
      h("span", null, e.titre),
      e.detail ? h("span", { class: "detail" }, e.detail) : null));
      return lignes;
    }));
    champ.setAttribute("aria-activedescendant", `palette-${choisi}`);
  };
  const majChoix = () => {
    for (const li of liste.querySelectorAll(".palette-item")) li.setAttribute("aria-selected", String(li.id === `palette-${choisi}`));
    champ.setAttribute("aria-activedescendant", `palette-${choisi}`);
    liste.querySelector(`#palette-${choisi}`)?.scrollIntoView({ block: "nearest" });
  };
  const lancer = (i, { secondaire = false } = {}) => {
    const e = affiches[i];
    fermer();
    if (e) {
      if (secondaire && typeof e.faireSecondaire === "function") e.faireSecondaire();
      else e.faire();
    } else if (champ.value.trim()) contexte.noter(champ.value.trim());
  };
  champ.addEventListener("input", () => {
    choisi = 0;
    dessiner();
  });
  champ.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      choisi = Math.min(affiches.length - 1, choisi + 1);
      majChoix();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      choisi = Math.max(0, choisi - 1);
      majChoix();
    } else if (e.key === "Enter") {
      e.preventDefault();
      lancer(choisi, { secondaire: e.shiftKey });
    }
  });
  dessiner();

  // Ce qui se cherche par son nom : tâches actives, conversations, listes, dossiers, incubateur, réglages.
  const [planRes, dashRes, projRes, convs, listes, dossiers, incubateur, reglages] = await Promise.allSettled([
    sait("plan-studio-v1") || sait("taches-remy-v1") ? api("/api/plan", { delai: 8000 }) : Promise.resolve(null),
    api("/api/dashboard", { delai: 8000 }),
    sait("projets-v1") ? api("/api/projets", { delai: 8000 }) : Promise.resolve(null),
    api("/api/conversations", { delai: 8000 }),
    api("/api/listes", { delai: 8000 }),
    api("/api/dossiers", { delai: 8000 }),
    sait("incubateur-v1") ? api("/api/incubateur", { delai: 8000 }) : Promise.resolve(null),
    import("./vues/reglages.js").then(async (m) => {
      await m.prechargerReglages?.().catch(() => {});
      return m;
    }),
  ]);
  if (!d.isConnected) return;
  elements.push(...lignesTachesActives({
    plan: planRes.status === "fulfilled" ? planRes.value : null,
    dashboard: dashRes.status === "fulfilled" ? dashRes.value : null,
    projets: projRes.status === "fulfilled" ? projRes.value : null,
    contexte,
  }));
  if (convs.status === "fulfilled" && Array.isArray(convs.value)) {
    elements.push(...convs.value.slice(0, 200).map((c) => ({ groupe: "Conversations", titre: c.title || "Sans titre", icone: c.prive ? "cadenas" : "remy", faire: aller(`remy/${encodeURIComponent(c.id)}`) })));
  }
  if (listes.status === "fulfilled") elements.push(...(listes.value?.listes || []).map((l) => ({ groupe: "Listes", titre: l.nom, icone: "liste", mots: "liste courses", faire: aller(`projets/liste/${encodeURIComponent(l.id)}`) })));
  if (dossiers.status === "fulfilled") elements.push(...(dossiers.value?.dossiers || []).map((x) => ({ groupe: "Dossiers", titre: x.nom, icone: "dossier", mots: "dossier projet", faire: aller(`projets/dossier/${encodeURIComponent(x.id)}`) })));
  if (incubateur.status === "fulfilled" && incubateur.value) {
    const idees = Array.isArray(incubateur.value.elements)
      ? incubateur.value.elements
      : Array.isArray(incubateur.value.idees)
        ? incubateur.value.idees
        : (Array.isArray(incubateur.value) ? incubateur.value : []);
    elements.push(...idees.slice(0, 80).map((idObj) => ({
      groupe: "Incubateur",
      titre: idObj.titre || idObj.texte || "Idée",
      icone: "incubateur",
      mots: "incubateur idee",
      faire: aller("projets/incubateur"),
    })));
  }
  if (reglages.status === "fulfilled") reglagesModule = reglages.value;
  dessiner();
}

/**
 * Les lignes fixes de la palette (vues et actions), selon ce que la tour
 * sait faire (`sait`). Pures : les tests les cherchent comme Sam les tape.
 */
export function lignesDeBase({ contexte, vues, vueCourante = () => null, sait: connait = sait }) {
  const aller = (r) => () => contexte.aller(r);
  return [
    ...vues.map((v, i) => ({ groupe: "Aller à", titre: v.titre, icone: v.icone, detail: `${ctrl} ${i + 1}`, faire: aller(v.id) })),
    { groupe: "Actions", titre: "Noter quelque chose", icone: "plus", detail: "N", faire: () => contexte.noter() },
    { groupe: "Actions", titre: "Premier domino (5 min)", icone: "domino", detail: "F", mots: "domino focus 5 minutes demarrer concentration", faire: () => import("./vues/focus.js").then((m) => m.lancerFocusRapide({ mode: "domino5", contexte, vueCourante })) },
    { groupe: "Actions", titre: "Mode Focus plein écran", icone: "pleinEcran", mots: "focus minuteur concentration profond", faire: () => import("./vues/focus.js").then((m) => m.lancerFocusRapide({ mode: "focus", contexte, vueCourante })) },
    { groupe: "Actions", titre: "Studio Planification · Semaine", icone: "studio", detail: "P", mots: "studio calendrier semaine planning", faire: aller("plan") },
    { groupe: "Actions", titre: "Studio Planification · 3 Jours", icone: "studio", mots: "studio calendrier 3 jours planning", faire: aller("plan/3jours") },
    { groupe: "Actions", titre: "Studio Planification · Jour", icone: "studio", mots: "studio calendrier jour frise", faire: aller("plan/jour") },
    { groupe: "Actions", titre: "Soulager ma semaine (Scénarios A/B/C)", icone: "soulager", mots: "soulager surcharge arbitrage deborde scenarios", faire: aller("plan/soulager") },
    { groupe: "Actions", titre: "Créer une tâche", icone: "coche", mots: "creer ajouter tache faire", faire: () => contexte.noter("Faire ") },
    { groupe: "Actions", titre: "Ajouter un rendez-vous", icone: "horloge", mots: "creer ajouter rdv agenda evenement", faire: () => contexte.noter("RDV ") },
    { groupe: "Actions", titre: "Ajouter aux courses", icone: "chariot", mots: "courses acheter liste supermarche", faire: () => contexte.noter("Acheter ") },
    { groupe: "Actions", titre: "Incubateur d'idées", icone: "incubateur", mots: "incubateur idees maturation", faire: aller("projets/incubateur") },
    { groupe: "Actions", titre: "Nouvelle conversation", icone: "remy", faire: aller("remy/nouvelle") },
    { groupe: "Actions", titre: "Nouvelle conversation privée", icone: "cadenas", faire: () => { try { localStorage.setItem("remy-nouvelle-privee", "true"); } catch {} contexte.aller("remy/nouvelle"); } },
    { groupe: "Actions", titre: "Rafraîchir la vue", icone: "rafraichir", faire: () => vueCourante()?.module?.actualiser?.() },
    // L'appel (bouton téléphone en tête d'une conversation) : une conversation neuve, puis l'appel.
    { groupe: "Actions", titre: "Appeler Rémy", icone: "telephone", mots: "appel mode appel voix parler téléphone", faire: () => { local.ecrire("remy-appeler", Date.now()); contexte.aller("remy/nouvelle"); } },
    { groupe: "Actions", titre: "Rappels", icone: "cloche", faire: aller("projets/rappels") },
    { groupe: "Actions", titre: "Trier les rappels", icone: "entonnoir", mots: "rappels à traiter tri trier catégories", faire: aller("projets/rappels/tri") },
    { groupe: "Actions", titre: "Catégories", icone: "curseurs", mots: "catégories étiquettes", faire: aller("projets/categories") },
    // L'historique des actions, avec son « Annuler » (Projets › Historique ; l'horloge d'Aujourd'hui).
    connait("historique-v1") || connait("historique-v2") ? { groupe: "Actions", titre: "Historique des actions", icone: "horloge", mots: "historique annuler défaire journal", faire: aller("projets/historique") } : null,
    { groupe: "Actions", titre: "Annuler le dernier geste", icone: "retour", detail: `${ctrl} Z`, mots: "undo rebrousser", faire: () => annulerDerniereAction().then((ok) => { if (!ok) dire("Aucune action récente à annuler ici."); }) },
    // Les feuilles d'Aujourd'hui (#/aujourdhui/<quoi>, contrat B) et la journée préparée pour Rémy (contrat C).
    { groupe: "Actions", titre: "À voir avec Rémy", icone: "remy", mots: "boîte sujets nuit", faire: aller("aujourdhui/boite") },
    connait("rituel-v1") ? { groupe: "Actions", titre: "Briefing du matin", icone: "soleil", mots: "rituel matin", faire: aller("aujourdhui/briefing") } : null,
    connait("rituel-v1") ? { groupe: "Actions", titre: "Bilan du soir", icone: "lune", mots: "rituel soir energie motivation", faire: aller("aujourdhui/bilan") } : null,
    connait("a-trancher-v1") ? { groupe: "Actions", titre: "À trancher", icone: "liste", mots: "trier tri ménage", faire: aller("aujourdhui/trancher") } : null,
    connait("a-trancher-v1") ? { groupe: "Actions", titre: "Revue de la semaine", icone: "calendrier", mots: "dimanche hebdo ceo levier equilibre", faire: aller("aujourdhui/revue") } : null,
    connait("a-trancher-v1") ? { groupe: "Actions", titre: "Retards au retour", icone: "retard", mots: "retard retards en retard absent absence", faire: aller("aujourdhui/retards") } : null,
    { groupe: "Actions", titre: "Faire connaissance", icone: "personne", mots: "onboarding présentation connaissance découvrir", faire: aller("aujourdhui/connaissance") },
    connait("semaine-v1") ? { groupe: "Actions", titre: "Prochaines heures", icone: "horloge", detail: "H", mots: "maintenant ce soir demain matin pourquoi ordre projet heures", faire: () => import("./vues/heures.js").then((m) => m.ouvrir({ contexte })) } : null,
    connait("planning-remy-v1") ? { groupe: "Actions", titre: "Le planning de Rémy, à côté de Motion", icone: "deplacer", mots: "planificateur fantôme comparer motion écarts pourquoi ordre jugement", faire: () => import("./vues/planning-remy.js").then((m) => m.ouvrir({ contexte })) } : null,
    connait("semaine-v1") ? { groupe: "Actions", titre: "Les 7 jours à l'échelle", icone: "horloge", mots: "semaine demain échelle", faire: aller("aujourdhui/echelle/7jours") } : null,
    { groupe: "Actions", titre: "Bascule Motion / Google & Horaires nommés", icone: "curseurs", mots: "bascule motion google horaires ics abonnement", faire: aller("reglages/taches-agenda") },
    { groupe: "Actions", titre: "Autonomie par famille d'actions", icone: "bouclier", mots: "autonomie permissions niveaux", faire: aller("reglages/autonomie") },
    { groupe: "Actions", titre: "Organiser ma journée avec Rémy", icone: "remy", mots: "journée planning organiser", faire: organiserLaJournee(contexte) },
    { groupe: "Actions", titre: "Thème clair", icone: "soleil", faire: () => appliquerTheme("light") },
    { groupe: "Actions", titre: "Thème sombre", icone: "lune", faire: () => appliquerTheme("dark") },
    { groupe: "Actions", titre: "Thème automatique", icone: "ecran", faire: () => appliquerTheme("auto") },
    { groupe: "Actions", titre: "Raccourcis clavier", icone: "clavier", detail: "?", faire: () => import("./main.js").then((m) => m.aideRaccourcis()) },
    { groupe: "Actions", titre: "Interface classique", icone: "externe", faire: () => { location.href = "/classique.html"; } },
  ].filter(Boolean);
}

/**
 * Les lignes qui répondent à `q` (accents ignorés, tous les mots présents
 * dans le titre ou les mots-clés), les mieux placées d'abord ; sans rien
 * tapé, les vues et les actions.
 */
export function filtrer(elements, q) {
  const plie = plier(String(q || "").trim());
  const mots = plie.split(/\s+/).filter(Boolean);
  const r = elements
    .map((e) => {
      const t = plier(`${e.titre} ${e.mots || ""}`);
      if (mots.length && !mots.every((m) => t.includes(m))) return null;
      const titre = plier(e.titre);
      const baseScore = !mots.length ? 0 : titre === plie ? 3 : titre.startsWith(mots[0]) ? 2 : t.includes(` ${mots[0]}`) ? 1 : 0;
      const score = baseScore - (e.penaliteTri || 0);
      return { e, score };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || ORDRE.indexOf(a.e.groupe) - ORDRE.indexOf(b.e.groupe))
    .slice(0, 44)
    .map((x) => x.e);
  return mots.length ? r : r.filter((e) => e.groupe === "Aller à" || e.groupe === "Actions");
}

/**
 * « Organiser ma journée avec Rémy » : le clic est le geste, la question part
 * dans une conversation neuve titrée « JJ/MM/AAAA · Journée » (contrat C).
 */
function organiserLaJournee(contexte) {
  return () => {
    const d = new Date();
    const titre = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()} · Journée`;
    local.ecrire("remy-envoi", { texte: "Organise ma journée : regarde mon agenda et mes tâches, dis-moi par quoi commencer et ce qui est en retard. Pose tes questions d'un coup si tu en as.", a: Date.now(), titre });
    contexte.aller("remy/nouvelle");
  };
}
