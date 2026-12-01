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
export async function ouvrirFocus({ tache, mode = "focus", minutes = null, apres, surTerminer, enChargement = false } = {}) {
  if (dialogueOuvert) {
    dialogueOuvert.close();
    dialogueOuvert.remove();
    dialogueOuvert = null;
  }
  clearInterval(intervalle);

  let tacheActive = tache || { id: null, titre: "Concentration profonde" };
  const estDomino = mode === "domino5";
  let dureeCibleMin = minutes ?? (estDomino ? 5 : Math.max(10, Math.min(90, Math.round(tacheActive?.duree || 25))));
  const debutMs = Date.now();
  let finCibleMs = debutMs + dureeCibleMin * 60e3;
  let totalPrevuMin = dureeCibleMin;
  let prolongeeManuellement = false;
  let notifieFin = false;
  let enPause = false;
  let pauseDebut = 0;

  const idTacheInitial = tacheActive?.tacheId || tacheActive?.id || null;
  if (!enChargement && sait("focus-domino-v1") && idTacheInitial) {
    ecrire("/api/focus/demarrer", { tacheId: idTacheInitial, mode: estDomino ? "domino5" : "focus", minutes: dureeCibleMin }).catch(() => {});
  }
  local.ecrire(CLE_SESSION_LOCALE, {
    tacheId: idTacheInitial,
    titre: tacheActive?.titre || "Session Focus",
    mode,
    debutMs,
    finCibleMs,
    prevuMin: tacheActive?.duree || dureeCibleMin,
  });

  const R = 100;
  const CIRC = 2 * Math.PI * R;
  const couleur = couleurBloc(tacheActive);
  const domInit = infoDomaine(tacheActive?.horaire || tacheActive?.categorieVie || tacheActive?.projet);

  const chronoEl = h("div", { class: "focus-chrono" }, formaterChrono(dureeCibleMin * 60));
  const prevuReelEl = h("div", { class: "focus-prevu-reel" });
  const titreEl = h("h2", { class: "focus-titre" }, enChargement ? "Préparation de ta session…" : (tacheActive?.titre || "Concentration profonde"));
  const pourquoiZone = h("p", { class: "aide", hidden: !tacheActive?.pourquoi?.texte }, tacheActive?.pourquoi?.texte || "");
  const domSlot = h("span", { class: "focus-domaine-slot" },
    domInit ? h("span", { class: "puce-domaine", style: { "--domaine-couleur": domInit.couleur, "--domaine-fond": domInit.fond } }, icone(domInit.icone), domInit.libelle) : null);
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
    const ecouleMin = Math.max(1, Math.round((Date.now() - debutMs) / 60e3));
    if (sait("focus-domino-v1")) {
      ecrire("/api/focus/terminer", { accomplie }).catch(() => {});
    }
    if (accomplie && surTerminer) {
      await surTerminer(tacheActive);
    } else if (accomplie) {
      dire(`« ${tacheActive?.titre || "Session"} » terminée (${ecouleMin} min réelles).`, { genre: "succes" });
    } else {
      dire(`Session Focus refermée (${ecouleMin} min concentrées).`, { genre: "info" });
    }
    apres?.();
  };

  const prolongerSession = (ajoutMin) => {
    prolongeeManuellement = true;
    finCibleMs += ajoutMin * 60e3;
    totalPrevuMin += ajoutMin;
    notifieFin = false;
    const s = sessionFocusCourante();
    if (s) local.ecrire(CLE_SESSION_LOCALE, { ...s, finCibleMs });
    // Mise à jour optimiste immédiate du compteur sans attendre l'aller-retour réseau !
    majTick();
    dire(`+${ajoutMin} min ajoutées au Focus.`, { genre: "succes", duree: 2200 });
    if (sait("focus-domino-v1")) {
      ecrire("/api/focus/prolonger", { minutes: ajoutMin }).catch(() => {});
    }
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
    const estime = tacheActive?.duree ? duree(tacheActive.duree) : duree(totalPrevuMin);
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
        const vueRetour = (typeof location !== "undefined" ? location.hash.replace(/^#\/?/, "") : "") || "aujourdhui";
        bureau.notifier(
          estDomino ? "Premier domino (5 min) accompli" : "Session Focus terminée",
          tacheActive?.titre ? `« ${tacheActive.titre} » — tu continues sur ta lancée ou tu termines ?` : "Beau travail d'attention.",
          `focus-fin@${debutMs}`,
          vueRetour
        ).catch(() => {});
      }
    }
  }

  const d = h("dialog", { class: "feuille focus-plein-ecran", "aria-label": estDomino ? "Premier domino 5 minutes" : "Mode Focus" },
    h("div", { class: "focus-corps" },
      h("div", { class: "focus-barre-haut" },
        h("span", { class: "focus-mode-pilule" }, icone(estDomino ? "domino" : "eclair"), estDomino ? "Premier domino · 5 min" : "Mode Focus"),
        domSlot,
        h("button", { type: "button", class: "btn-fermer", "aria-label": "Quitter le mode Focus", onclick: () => fermerProprement(false) }, h("span", null, icone("fermer")))),
      titreEl,
      pourquoiZone,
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

  d.associerTache = (nouvTache) => {
    if (!d.isConnected || dialogueOuvert !== d || !nouvTache) return;
    tacheActive = nouvTache;
    titreEl.textContent = nouvTache.titre || "Concentration profonde";
    if (nouvTache.pourquoi?.texte) {
      pourquoiZone.textContent = nouvTache.pourquoi.texte;
      pourquoiZone.hidden = false;
    } else {
      pourquoiZone.hidden = true;
    }
    const nouvDom = infoDomaine(nouvTache.horaire || nouvTache.categorieVie || nouvTache.projet);
    vider(domSlot, nouvDom ? h("span", { class: "puce-domaine", style: { "--domaine-couleur": nouvDom.couleur, "--domaine-fond": nouvDom.fond } }, icone(nouvDom.icone), nouvDom.libelle) : null);
    const nouvCoul = couleurBloc(nouvTache);
    if (nouvCoul && !nouvCoul.startsWith("var(")) cercleProg.style.stroke = nouvCoul;
    if (!estDomino && minutes == null && !prolongeeManuellement && nouvTache.duree) {
      dureeCibleMin = Math.max(10, Math.min(90, Math.round(nouvTache.duree)));
      totalPrevuMin = dureeCibleMin;
      finCibleMs = debutMs + dureeCibleMin * 60e3;
    }
    const tid = nouvTache.tacheId || nouvTache.id || null;
    local.ecrire(CLE_SESSION_LOCALE, {
      tacheId: tid,
      titre: nouvTache.titre || "Session Focus",
      mode,
      debutMs,
      finCibleMs,
      prevuMin: nouvTache.duree || totalPrevuMin,
    });
    if (sait("focus-domino-v1") && tid) {
      ecrire("/api/focus/demarrer", { tacheId: tid, mode: estDomino ? "domino5" : "focus", minutes: totalPrevuMin }).catch(() => {});
    }
    majTick();
  };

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

/** Raccourci global `F` ou commande Ctrl+K : ouvre l'overlay immédiatement (0 ms de silence) et reste sur la vue courante à la fermeture. */
export async function lancerFocusRapide({ mode = "domino5", contexte, vueCourante } = {}) {
  const existante = sessionFocusCourante();
  const rafraichirVueCourante = () => {
    // Revenir proprement à la vue où l'on se trouvait (ex. #/plan Studio) sans jamais forcer #/aujourdhui !
    vueCourante?.()?.module?.actualiser?.();
  };
  const terminerTacheRapidement = async (cible) => {
    const tid = cible?.tacheId || cible?.id;
    if (!tid) {
      dire("Session accomplie.", { genre: "succes" });
      return;
    }
    try {
      const r = await ecrire("/api/motion/apply", {
        actions: [{ type: "terminer", id: tid, nom: cible.titre || "Tâche" }],
        resume: `Terminée depuis Focus (${cible.titre || "Tâche"})`,
      });
      dire(`« ${cible.titre || "Tâche"} » terminée.`, {
        genre: "succes",
        action: r?.ledgerId ? {
          libelle: "Annuler",
          faire: async () => {
            await ecrire("/api/motion/undo", { id: r.ledgerId }).catch(() => {});
            rafraichirVueCourante();
          },
        } : null,
      });
    } catch {
      dire(`« ${cible.titre || "Session"} » terminée.`, { genre: "succes" });
    }
  };

  if (existante?.titre && existante?.tacheId) {
    return ouvrirFocus({
      tache: { id: existante.tacheId, titre: existante.titre, duree: existante.prevuMin || (mode === "domino5" ? 5 : 25) },
      mode,
      apres: rafraichirVueCourante,
      surTerminer: terminerTacheRapidement,
    });
  }

  // Ouvre le Focus tout de suite sans attendre /api/dashboard !
  const dlg = await ouvrirFocus({
    tache: { id: null, titre: "Préparation de ta session…", duree: mode === "domino5" ? 5 : 25 },
    mode,
    enChargement: true,
    apres: rafraichirVueCourante,
    surTerminer: terminerTacheRapidement,
  });

  api("/api/dashboard", { delai: 12000 })
    .then((d) => {
      const items = d?.journee?.items || [];
      const m = Date.now();
      const cible = items.find((x) => x.type === "tache" && !x.fait && (x.fin ?? x.debut + 1800e3) > m)
        || (d?.journee?.aFaire || [])[0]
        || { id: null, titre: "Session de concentration", duree: mode === "domino5" ? 5 : 25 };
      dlg?.associerTache?.(cible);
    })
    .catch(() => {
      dlg?.associerTache?.({ id: null, titre: mode === "domino5" ? "Premier domino" : "Session de concentration", duree: mode === "domino5" ? 5 : 25 });
    });

  void contexte;
  return dlg;
}
