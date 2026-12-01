// Mode Focus plein écran apaisé & Premier domino (5 min) (`focus-domino-v1`).
// - Premier domino (5 min) : brise l'inertie (« commence juste 5 minutes »).
// - Mode Focus : minuteur apaisé à chiffres tabulaires, suivi prévu vs réel,
//   prolongation +5/+15 min, fin de session journalisée sur la tour, et
//   notification Windows native si la fenêtre est en arrière-plan.
import { api, ecrire, sait } from "../api.js";
import { h, vider, icone, bouton, dire, duree, heure, occupe, local } from "../ui.js";
import { infoDomaine, couleurBloc } from "../couleurs.js";
import * as bureau from "../bureau.js";

const CLE_SESSION_LOCALE = "remy-focus-session";
let dialogueOuvert = null;
let intervalle = null;

export function sessionFocusCourante() {
  return local.lire(CLE_SESSION_LOCALE, null);
}

function formaterChrono(sec) {
  const neg = sec < 0;
  const abs = Math.abs(Math.round(sec));
  const mm = Math.floor(abs / 60);
  const ss = abs % 60;
  return `${neg ? "+" : ""}${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

/**
 * Démarre ou reprend une session Focus / Premier domino 5 min.
 * `tache` : { id, titre, projet, horaire, duree, debut, fin }
 * `mode` : "domino5" | "focus"
 */
export async function ouvrirFocus({ tache, mode = "focus", minutes = null, apres, surTerminer } = {}) {
  if (dialogueOuvert) {
    dialogueOuvert.close();
    dialogueOuvert.remove();
    dialogueOuvert = null;
  }
  clearInterval(intervalle);

  const estDomino = mode === "domino5";
  const dureeCibleMin = minutes ?? (estDomino ? 5 : Math.max(10, Math.min(90, Math.round(tache?.duree || 25))));
  const debutMs = Date.now();
  let finCibleMs = debutMs + dureeCibleMin * 60e3;
  let totalPrevuMin = dureeCibleMin;
  let notifieFin = false;
  let enPause = false;
  let pauseDebut = 0;

  if (sait("focus-domino-v1") && tache?.id) {
    ecrire("/api/focus/demarrer", { tacheId: tache.id, mode: estDomino ? "domino5" : "focus", minutes: dureeCibleMin }).catch(() => {});
  }
  local.ecrire(CLE_SESSION_LOCALE, { tacheId: tache?.id || null, titre: tache?.titre || "Session Focus", mode, debutMs, finCibleMs, prevuMin: tache?.duree || dureeCibleMin });

  const R = 100;
  const CIRC = 2 * Math.PI * R;
  const couleur = couleurBloc(tache);
  const dom = infoDomaine(tache?.horaire || tache?.categorieVie || tache?.projet);

  const chronoEl = h("div", { class: "focus-chrono" }, formaterChrono(dureeCibleMin * 60));
  const prevuReelEl = h("div", { class: "focus-prevu-reel" });
  const encouragementEl = h("p", { class: "focus-encouragement" },
    estDomino
      ? "Premier domino : fais juste 5 minutes sans viser la perfection. Une fois lancé, l'élan fait le reste."
      : "Une seule chose sous les yeux. Tout le reste attend calmement dans Rémy.");

  const cercleProg = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  cercleProg.setAttribute("class", "focus-anneau-prog");
  cercleProg.setAttribute("cx", "114");
  cercleProg.setAttribute("cy", "114");
  cercleProg.setAttribute("r", String(R));
  cercleProg.setAttribute("stroke-dasharray", String(CIRC));
  cercleProg.setAttribute("stroke-dashoffset", "0");
  if (couleur && !couleur.startsWith("var(")) cercleProg.style.stroke = couleur;

  const cerclePiste = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  cerclePiste.setAttribute("class", "focus-anneau-piste");
  cerclePiste.setAttribute("cx", "114");
  cerclePiste.setAttribute("cy", "114");
  cerclePiste.setAttribute("r", String(R));

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 228 228");
  svg.setAttribute("class", "focus-anneau-svg");
  svg.setAttribute("aria-hidden", "true");
  svg.append(cerclePiste, cercleProg);

  const fermerProprement = async (accomplie = false) => {
    clearInterval(intervalle);
    intervalle = null;
    local.effacer(CLE_SESSION_LOCALE);
    if (dialogueOuvert) {
      if (dialogueOuvert.open) dialogueOuvert.close();
      dialogueOuvert.remove();
      dialogueOuvert = null;
    }
    if (sait("focus-domino-v1")) {
      await ecrire("/api/focus/terminer", { accomplie }).catch(() => {});
    }
    const ecouleMin = Math.max(1, Math.round((Date.now() - debutMs) / 60e3));
    if (accomplie && surTerminer) {
      surTerminer();
    } else if (accomplie) {
      dire(`« ${tache?.titre || "Session"} » terminée (${ecouleMin} min réelles).`, { genre: "succes" });
    } else {
      dire(`Session Focus refermée (${ecouleMin} min concentrées).`, { genre: "info" });
    }
    apres?.();
  };

  const prolongerSession = async (ajoutMin) => {
    finCibleMs += ajoutMin * 60e3;
    totalPrevuMin += ajoutMin;
    notifieFin = false;
    const s = sessionFocusCourante();
    if (s) local.ecrire(CLE_SESSION_LOCALE, { ...s, finCibleMs });
    if (sait("focus-domino-v1")) {
      await ecrire("/api/focus/prolonger", { minutes: ajoutMin }).catch(() => {});
    }
    majTick();
    dire(`+${ajoutMin} min ajoutées au Focus.`, { genre: "succes", duree: 2200 });
  };

  const btnPause = bouton("Pause", {
    classe: "papier",
    icone: "pause",
    onclick: () => {
      if (!enPause) {
        enPause = true;
        pauseDebut = Date.now();
        btnPause.querySelector(".lib").textContent = "Reprendre";
      } else {
        finCibleMs += Date.now() - pauseDebut;
        enPause = false;
        btnPause.querySelector(".lib").textContent = "Pause";
        majTick();
      }
    },
  });

  function majTick() {
    if (enPause) return;
    const maintenant = Date.now();
    const resteSec = (finCibleMs - maintenant) / 1000;
    const ecouleMin = Math.max(0, Math.floor((maintenant - debutMs) / 60e3));
    const estime = tache?.duree ? duree(tache.duree) : duree(totalPrevuMin);
    chronoEl.textContent = formaterChrono(resteSec);
    prevuReelEl.textContent = resteSec >= 0
      ? `Prévu ${estime} · Écoulé ${ecouleMin} min · Fin ${heure(finCibleMs)}`
      : `Dépassement · Prévu ${estime} · Réel ${ecouleMin} min`;
    const ratio = Math.min(1, Math.max(0, (maintenant - debutMs) / Math.max(1000, finCibleMs - debutMs)));
    cercleProg.setAttribute("stroke-dashoffset", String(CIRC * (1 - ratio)));
    cercleProg.classList.toggle("depasse", resteSec < 0);

    if (resteSec <= 0 && !notifieFin) {
      notifieFin = true;
      encouragementEl.textContent = estDomino
        ? "Bravo, les 5 minutes du premier domino sont faites ! Continue sur ta lancée ou marque la tâche terminée."
        : "Créneau Focus écoulé. Tu peux conclure maintenant ou prolonger de 15 minutes.";
      if (bureau.estBureau()) {
        bureau.notifier(
          estDomino ? "Premier domino (5 min) accompli" : "Session Focus terminée",
          tache?.titre ? `« ${tache.titre} » — tu continues sur ta lancée ou tu termines ?` : "Beau travail d'attention.",
          `focus-fin@${debutMs}`,
          "aujourdhui"
        ).catch(() => {});
      }
    }
  }

  const d = h("dialog", { class: "feuille focus-plein-ecran", "aria-label": estDomino ? "Premier domino 5 minutes" : "Mode Focus" },
    h("div", { class: "focus-corps" },
      h("div", { class: "focus-barre-haut" },
        h("span", { class: "focus-mode-pilule" }, icone(estDomino ? "domino" : "eclair"), estDomino ? "Premier domino · 5 min" : "Mode Focus"),
        dom ? h("span", { class: "puce-domaine", style: { "--domaine-couleur": dom.couleur, "--domaine-fond": dom.fond } }, icone(dom.icone), dom.libelle) : null,
        h("button", { type: "button", class: "btn-fermer", "aria-label": "Quitter le mode Focus", onclick: () => fermerProprement(false) }, h("span", null, icone("fermer")))),
      h("h2", { class: "focus-titre" }, tache?.titre || "Concentration profonde"),
      tache?.pourquoi?.texte ? h("p", { class: "aide" }, tache.pourquoi.texte) : null,
      h("div", { class: "focus-anneau-wrap" },
        svg,
        h("div", { class: "focus-centre" }, chronoEl, prevuReelEl)),
      encouragementEl,
      h("div", { class: "focus-actions" },
        bouton("Terminer la tâche", { classe: "signal", icone: "coche", onclick: (ev) => occupe(ev.currentTarget, () => fermerProprement(true)) }),
        bouton("+5 min", { classe: "papier", onclick: () => prolongerSession(5) }),
        bouton("+15 min", { classe: "papier", onclick: () => prolongerSession(15) }),
        btnPause,
        bouton("Quitter sans cocher", { classe: "texte", onclick: () => fermerProprement(false) }))));

  d.addEventListener("cancel", (e) => {
    e.preventDefault();
    fermerProprement(false);
  });

  document.body.append(d);
  d.showModal();
  d.querySelector(".focus-actions .btn")?.focus();
  dialogueOuvert = d;
  majTick();
  intervalle = setInterval(majTick, 1000);
  return d;
}

/** Raccourci global `F` ou commande Ctrl+K : lance un Premier domino 5 min sur la tâche courante du jour. */
export async function lancerFocusRapide({ mode = "domino5", contexte } = {}) {
  try {
    const d = await api("/api/dashboard", { delai: 12000 });
    const items = d?.journee?.items || [];
    const m = Date.now();
    const cible = items.find((x) => x.type === "tache" && !x.fait && (x.fin ?? x.debut + 1800e3) > m)
      || (d?.journee?.aFaire || [])[0]
      || { id: null, titre: "Session de concentration", duree: mode === "domino5" ? 5 : 25 };
    return ouvrirFocus({ tache: cible, mode, apres: () => contexte?.aller?.("aujourdhui") });
  } catch {
    return ouvrirFocus({ tache: { id: null, titre: "Premier domino", duree: 5 }, mode });
  }
}
