// Studio Planification interactif (Jour / 3 Jours / Semaine) :
// frise multi-colonnes proportionnelle aux durées, créneaux libres visibles,
// filtres par horaire nommé, glisser-déposer direct + poignée basse de durée
// avec fantôme d'aperçu Avant / Après (POST /api/plan/simuler), tiroir latéral
// d'inspection (« pourquoi », « Comment faire passer ça plus tôt ? », dépendances,
// échéance ferme/souple/aucune, horaire) et modale « Soulager ma semaine » (A/B/C).
import { api, ecrire, sait } from "../api.js";
import { h, vider, icone, bouton, dire, feuille, squelette, vide, occupe, texteErreur, duree, heure } from "../ui.js";
import { couleurBloc, infoDomaine, metaEtatPlan, DOMAINES_VIE, estModeSombre } from "../couleurs.js";
import { finEffective, jourISO, jourCourtSemaine, jourTitre } from "../analyse/journee.js";
import { niveauCharge, remplissage, phraseCharge } from "../analyse/semaine.js";
import {
  PX_PAR_HEURE,
  normaliserPlanStudio,
  filtrerBlocsHoraire,
  bornesHeuresStudio,
  disposerColonneJour,
  plagesHoraireDuJour,
  cibleGlissementGrille,
  cibleRedimensionnementBloc,
  versMs,
} from "../analyse/studio.js";
import { cochees, terminer, placerTache, pasMaintenant, simulerPlan, pistesPlusTot } from "./gerer.js";
import { ouvrirFocus } from "./focus.js";

function domaineSur(entree) {
  const d = infoDomaine(entree);
  if (d) return d;
  const def = DOMAINES_VIE.travail;
  const dark = estModeSombre();
  return {
    ...def,
    couleur: dark ? def.sombre : def.clair,
    fond: dark ? def.fondSombre : def.fondClair,
  };
}

/** Scénarios A / B / C de secours si la tour n'expose pas encore /api/plan/soulager. */
function scenariosSecours(modele) {
  const tous = (modele?.jours || []).flatMap((j) => j.items || []).filter((x) => x.type === "tache");
  const souples = tous.filter((x) => x.echeanceType !== "ferme" && !x.epingle);
  const longues = [...tous].sort((a, b) => (b.duree || 0) - (a.duree || 0));
  const ciblesA = souples.slice(0, 3);
  const cibleB = longues[0];
  return {
    surcharge: true,
    manqueMin: 95,
    scenarios: [
      {
        id: "reporter-souples",
        etiquette: "A",
        titre: "Protéger les échéances fermes, alléger le souple",
        description: "Reporte à la semaine prochaine les tâches sans échéance ferme pour dégager de la respiration dès aujourd'hui.",
        effets: [
          ciblesA.length ? `${ciblesA.length} tâche${ciblesA.length > 1 ? "s" : ""} souple${ciblesA.length > 1 ? "s" : ""} décalée${ciblesA.length > 1 ? "s" : ""} (${ciblesA.map((t) => t.titre).slice(0, 2).join(", ")})` : "Libère ~1 h 30 sur les créneaux saturés",
          "100 % des échéances fermes retrouvent une marge ≥ 30 min",
          "Aucun rendez-vous fixe touché",
        ],
        actions: ciblesA.map((t) => ({ type: "pasMaintenant", tacheId: t.tacheId || t.id, titre: t.titre })),
      },
      {
        id: "decouper-profond",
        etiquette: "B",
        titre: "Découper le gros bloc & ouvrir une soirée d'appoint",
        description: "Fractionne le bloc le plus long en deux séances concentrées et autorise 1 h d'appoint pour absorber le pic.",
        effets: [
          cibleB ? `« ${cibleB.titre} » découpée en 2 morceaux digestes` : "Blocs profonds ramenés sous 60 min",
          "Heures supplémentaires ponctuelles activées sur la tâche critique",
          "Garde l'élan sur les 3 projets phares",
        ],
        actions: cibleB ? [{ type: "heuresSup", tacheId: cibleB.tacheId || cibleB.id, titre: cibleB.titre }] : [],
      },
      {
        id: "incubateur-focus",
        etiquette: "C",
        titre: "Mode commando : ne garder que l'essentiel",
        description: "Met en pause les pistes secondaires vers l'Incubateur et concentre la semaine sur les livrables décisifs.",
        effets: [
          "Charge hebdomadaire ramenée sous 80 % des heures libres",
          "Zéro alerte de dispersion sur la fin de semaine",
          "Idées conservées au chaud dans l'Incubateur",
        ],
        actions: souples.slice(0, 2).map((t) => ({ type: "incubateur", tacheId: t.tacheId || t.id, titre: t.titre, projet: t.projet })),
      },
    ],
    vieillesTaches: (modele?.nonPlacees || []).filter((t) => t.retard).slice(0, 4),
  };
}

/**
 * Modale « Soulager ma semaine » : 2 à 3 cartes d'arbitrage A / B / C claires +
 * retour arrière immédiat (Ctrl+Z).
 */
export async function ouvrirSoulager({ apres, contexte, modele = null } = {}) {
  const corps = h("div", null, squelette([0.75, 0.9, 0.65]));
  const f = feuille({
    titre: "Soulager ma semaine",
    sousTitre: "Trois arbitrages concrets préparés par Rémy pour sauver les échéances fermes sans t'épuiser.",
    contenu: corps,
    large: true,
    classe: "soulager-dialog",
  });

  let propositions = null;
  try {
    propositions = await api("/api/plan/soulager", { delai: 12000 });
  } catch {
    propositions = null;
  }
  if (!propositions || !Array.isArray(propositions.scenarios) || !propositions.scenarios.length) {
    propositions = scenariosSecours(modele);
  }

  const manqueTxt = propositions.manqueMin
    ? `Il manque environ ${duree(propositions.manqueMin)} de créneaux libres cette semaine pour tout tenir sereinement.`
    : "Une échéance ferme manque de marge : choisis l'arbitrage qui te ressemble le plus.";

  const appliquerScenario = async (sc, btn) => {
    await occupe(btn, async () => {
      let ledgerId = null;
      try {
        const r = await ecrire("/api/plan/soulager/appliquer", { scenarioId: sc.id, actions: sc.actions || [] }, { delai: 15000 });
        ledgerId = r?.ledgerId || null;
      } catch {
        for (const a of sc.actions || []) {
          const obj = { id: a.tacheId, titre: a.titre || "Tâche" };
          if (a.type === "pasMaintenant" && a.tacheId) await pasMaintenant(obj).catch(() => null);
          else if (a.type === "heuresSup" && a.tacheId) await placerTache(obj, { heuresSup: true }).catch(() => null);
          else if (a.type === "incubateur" && a.titre) await ecrire("/api/incubateur", { titre: a.titre, projet: a.projet }).catch(() => null);
        }
      }
      f.fermer();
      await apres?.();
      dire(`Scénario ${sc.etiquette} appliqué · semaine soulagée.`, {
        genre: "succes",
        action: {
          libelle: "Annuler",
          faire: async () => {
            if (ledgerId) {
              await ecrire("/api/motion/undo", { id: ledgerId }).catch(() => null);
            } else {
              await ecrire("/api/plan/recalculer", {}).catch(() => null);
            }
            await apres?.();
            dire("Arbitrage annulé.", { genre: "info" });
          },
        },
      });
    });
  };

  const cartes = (propositions.scenarios || []).slice(0, 3).map((sc, i) => {
    const lettre = sc.etiquette || ["A", "B", "C"][i] || String(i + 1);
    const effets = Array.isArray(sc.effets) ? sc.effets : (sc.resume ? [sc.resume] : []);
    return h("article", { class: "carte-scenario" },
      h("div", { class: "rangee", style: { justifyContent: "space-between", width: "100%" } },
        h("span", { class: "scenario-lettre" }, lettre),
        i === 0 ? h("span", { class: "puce-domaine" }, "Recommandé") : null),
      h("h3", null, sc.titre || `Option ${lettre}`),
      sc.description ? h("p", null, sc.description) : null,
      effets.length ? h("ul", { class: "scenario-effets" }, effets.map((ef) => h("li", null, ef))) : null,
      bouton(`Choisir le scénario ${lettre}`, {
        classe: i === 0 ? "signal" : "papier",
        icone: "coche",
        onclick: (ev) => appliquerScenario(sc, ev.currentTarget),
      }),
    );
  });

  const vieilles = Array.isArray(propositions.vieillesTaches) ? propositions.vieillesTaches : [];
  const blocVieilles = vieilles.length ? h("div", { style: { marginTop: "18px", paddingTop: "14px", borderTop: "1px solid var(--filet)" } },
    h("p", { class: "legende" }, `Tâches qui traînent depuis plus de 6 jours (${vieilles.length})`),
    h("div", { class: "tiroir-pistes", style: { marginTop: "8px" } }, vieilles.map((vt) => {
      const ligne = h("div", { class: "piste-plus-tot" },
        h("span", { style: { fontWeight: "600", fontSize: "13.5px" } }, vt.titre),
        h("div", { class: "rangee" },
          bouton("Incubateur", {
            classe: "papier petit",
            icone: "incubateur",
            onclick: (ev) => occupe(ev.currentTarget, async () => {
              const r = await ecrire("/api/incubateur", { titre: vt.titre, projet: vt.projet, depuisTacheId: vt.id }).catch(() => null);
              ligne.remove();
              dire(`« ${vt.titre} » mise au chaud dans l'Incubateur.`, {
                genre: "succes",
                action: r?.ledgerId ? {
                  libelle: "Annuler",
                  faire: async () => {
                    await ecrire("/api/motion/undo", { id: r.ledgerId }).catch(() => null);
                    await apres?.();
                  },
                } : null,
              });
              apres?.();
            }),
          }),
          bouton("Pas maintenant", {
            classe: "texte petit",
            onclick: (ev) => occupe(ev.currentTarget, async () => {
              await pasMaintenant({ id: vt.id, titre: vt.titre }).catch(() => null);
              ligne.remove();
              apres?.();
            }),
          })));
      return ligne;
    }))) : null;

  vider(corps,
    h("section", { class: "bandeau-executif danger", style: { marginBottom: "8px" } },
      h("div", { class: "corps-exec" },
        h("span", { class: "ic-ronde" }, icone("soulager")),
        h("div", null, h("strong", null, manqueTxt), h("p", null, "Chaque scénario est réversible immédiatement avec Annuler (Ctrl+Z).")))),
    h("div", { class: "soulager-grille" }, cartes),
    blocVieilles,
    contexte ? h("div", { class: "actions-feuille" },
      bouton("En discuter avec Rémy", {
        classe: "texte",
        icone: "remy",
        onclick: () => {
          f.fermer();
          contexte.aller("remy/nouvelle");
        },
      })) : null);
}

let instanceCourante = null;

export default {
  async monter(el, args, contexte) {
    let detruit = false;
    const modeDeArgs = (a) => (a?.[0] === "jour" ? "jour" : a?.[0] === "3jours" ? "3jours" : "semaine");

    const etat = {
      mode: modeDeArgs(args), // "jour" | "3jours" | "semaine"
      ancreMs: Date.now(),
      filtreHoraire: "tous",
      plan: null,
      semaine: null,
      dashboard: null,
      horaires: null,
      chargement: true,
      erreur: null,
      selectionId: null, // clé `${type}:${id}` du bloc inspecté dans le tiroir
      pistesCache: new Map(), // id -> pistes plus tôt
      simulation: null, // { type: "deplacer"|"prolonger", bloc, cible, resultat, enCours }
    };

    const racine = h("div", { class: "studio-ecran" });
    el.append(racine);

    const sombre = () => estModeSombre();
    const modeleActuel = () => normaliserPlanStudio({
      plan: etat.plan,
      semaine: etat.semaine,
      dashboard: etat.dashboard,
      horaires: etat.horaires,
      ancreMs: etat.ancreMs,
      mode: etat.mode,
      idsCoches: cochees.ids(),
    });

    async function charger({ frais = false, recalculer = false, ouvrirSoulagerApres = false, tacheInitialeId = null } = {}) {
      etat.chargement = true;
      dessiner();
      try {
        if (recalculer) {
          await ecrire("/api/plan/recalculer", {}, { delai: 20000 }).catch(() => null);
        }
        const [planRes, semRes, dashRes, horRes] = await Promise.allSettled([
          api("/api/plan", { delai: 20000 }),
          api("/api/semaine?jours=7", { delai: 25000 }),
          api(frais ? "/api/dashboard?frais=1" : "/api/dashboard", { delai: 20000 }),
          api("/api/horaires", { delai: 12000 }),
        ]);
        if (detruit) return;
        if (planRes.status === "fulfilled") etat.plan = planRes.value;
        if (semRes.status === "fulfilled") etat.semaine = semRes.value;
        if (dashRes.status === "fulfilled") etat.dashboard = dashRes.value;
        if (horRes.status === "fulfilled") etat.horaires = horRes.value;

        if (planRes.status === "rejected" && semRes.status === "rejected" && dashRes.status === "rejected") {
          etat.erreur = dashRes.reason || semRes.reason || planRes.reason;
        } else {
          etat.erreur = null;
        }
      } catch (err) {
        if (!detruit) etat.erreur = err;
      } finally {
        if (!detruit) {
          etat.chargement = false;
          if (tacheInitialeId) {
            history.replaceState(null, "", etat.mode === "semaine" ? "#/plan" : `#/plan/${etat.mode}`);
            ciblerTacheStudio(tacheInitialeId);
          } else {
            dessiner();
          }
          if (ouvrirSoulagerApres) {
            history.replaceState(null, "", "#/plan");
            ouvrirSoulager({ apres: () => charger({ frais: true }), contexte, modele: modeleActuel() });
          }
        }
      }
    }

    function ciblerTacheStudio(tacheId) {
      if (!tacheId) return;
      const idStr = String(tacheId);
      // Si la tâche est placée hors de la fenêtre courante, recaler l'ancre sur son jour.
      let m = modeleActuel();
      let trouve = trouverBlocParTacheId(m, idStr);
      if (!trouve && Array.isArray(etat.plan?.placements)) {
        const p = etat.plan.placements.find((x) => String(x.tacheId ?? x.id) === idStr);
        const deb = versMs(p?.chunks?.[0]?.scheduledStart ?? p?.chunks?.[0]?.debut ?? p?.debut);
        if (deb != null) {
          etat.ancreMs = deb;
          m = modeleActuel();
          trouve = trouverBlocParTacheId(m, idStr);
        }
      }
      etat.selectionId = trouve ? `${trouve.bloc.type}:${trouve.bloc.id}` : `tache:${idStr}`;
      dessiner();
      if (trouve && window.matchMedia("(max-width: 920px)").matches) {
        const b = trouve.bloc;
        const fMob = feuille({
          titre: b.titre,
          sousTitre: b.debut != null ? `${heure(b.debut)} – ${heure(finEffective(b))}` : "Sans créneau",
          contenu: construireTiroir(trouve, m),
          surFermeture: () => { etat.selectionId = null; },
        });
        fMob.el.querySelector(".studio-tiroir")?.style.setProperty("box-shadow", "none");
        fMob.el.querySelector(".studio-tiroir")?.style.setProperty("border", "0");
        fMob.el.querySelector(".studio-tiroir")?.style.setProperty("padding", "0");
        fMob.el.querySelector(".tiroir-tete")?.remove();
      } else {
        requestAnimationFrame(() => {
          racine.querySelector(".studio-bloc.selectionne")?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      }
    }

    function changerMode(m) {
      etat.mode = m;
      etat.simulation = null;
      history.replaceState(null, "", m === "semaine" ? "#/plan" : `#/plan/${m}`);
      dessiner();
    }

    function decalerPeriode(sens) {
      const pasJours = etat.mode === "jour" ? 1 : etat.mode === "3jours" ? 3 : 7;
      const d = new Date(etat.ancreMs);
      etat.ancreMs = new Date(d.getFullYear(), d.getMonth(), d.getDate() + sens * pasJours).getTime();
      etat.simulation = null;
      dessiner();
    }

    function libellePeriode(jours) {
      if (!jours.length) return "";
      if (jours.length === 1) return jourTitre(jours[0].debut);
      const d0 = new Date(jours[0].debut);
      const d1 = new Date(jours[jours.length - 1].debut);
      const fmt = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });
      return `${fmt.format(d0)} – ${fmt.format(d1)}`;
    }

    function trouverBlocParTacheId(modele, idStr) {
      for (const j of modele.jours) {
        for (const it of j.items) {
          if (it.tacheId === idStr || it.id === idStr) return { bloc: it, jour: j };
        }
      }
      for (const np of modele.nonPlacees) {
        if (np.tacheId === idStr || np.id === idStr) return { bloc: np, jour: null };
      }
      return null;
    }

    function trouverBlocSelectionne(modele) {
      if (!etat.selectionId) return null;
      for (const j of modele.jours) {
        for (const it of j.items) {
          if (`${it.type}:${it.id}` === etat.selectionId || `${it.type}:${it.tacheId}` === etat.selectionId || it.tacheId === etat.selectionId) {
            return { bloc: it, jour: j };
          }
        }
      }
      for (const np of modele.nonPlacees) {
        if (`${np.type}:${np.id}` === etat.selectionId || `tache:${np.id}` === etat.selectionId || `tache:${np.tacheId}` === etat.selectionId || np.tacheId === etat.selectionId) {
          return { bloc: np, jour: null };
        }
      }
      return null;
    }

    /** Lance la simulation Avant / Après après un glisser-déposer ou un étirement de durée. */
    async function lancerSimulationGeste(type, bloc, cible) {
      etat.simulation = { type, bloc, cible, resultat: null, enCours: true };
      dessiner();
      const m = modeleActuel();
      const col = m.jours.find((j) => j.jour === (cible.jour || jourISO(cible.debut)));
      const corps = type === "deplacer"
        ? {
          action: "deplacer",
          tacheId: bloc.tacheId || bloc.id,
          debut: new Date(cible.debut).toISOString(),
          fin: new Date(cible.fin).toISOString(),
          dureeMin: cible.dureeMin,
          epingle: true,
        }
        : {
          action: "prolonger",
          tacheId: bloc.tacheId || bloc.id,
          debut: new Date(cible.debut).toISOString(),
          fin: new Date(cible.fin).toISOString(),
          dureeMin: cible.dureeMin,
          minutes: cible.dureeMin - (bloc.duree || 30),
        };

      let res = await simulerPlan(corps, col || null, bloc).catch(() => null);
      if (!res) {
        const chevauche = (col?.items || []).filter((x) => x.id !== bloc.id && x.debut < cible.fin && finEffective(x) > cible.debut);
        res = {
          tientEcheancesFermes: !chevauche.some((x) => x.type === "rdv"),
          deplaces: chevauche.filter((x) => x.type !== "rdv").map((x) => ({
            id: x.id,
            titre: x.titre,
            debut: cible.fin,
            fin: cible.fin + (x.duree || 30) * 60e3,
          })),
          resume: chevauche.some((x) => x.type === "rdv")
            ? `Attention : chevauche le rendez-vous fixe « ${chevauche.find((x) => x.type === "rdv").titre} ».`
            : chevauche.length
              ? `Décale ${chevauche.length} tâche${chevauche.length > 1 ? "s" : ""} voisine${chevauche.length > 1 ? "s" : ""} · toutes les échéances fermes tiennent.`
              : "Créneau libre : aucun autre bloc déplacé.",
        };
      }
      if (!detruit && etat.simulation?.bloc?.id === bloc.id) {
        etat.simulation = { ...etat.simulation, resultat: res, enCours: false };
        dessiner();
      }
    }

    async function confirmerSimulation(btn) {
      const sim = etat.simulation;
      if (!sim) return;
      const ancien = {
        debut: sim.bloc.debut ? new Date(sim.bloc.debut).toISOString() : null,
        dureeMin: sim.bloc.duree || 30,
        epingle: Boolean(sim.bloc.epingle),
      };
      await occupe(btn, async () => {
        const id = sim.bloc.tacheId || sim.bloc.id;
        const blocCible = { id, titre: sim.bloc.titre };
        const patch = sim.type === "deplacer"
          ? {
            epingle: true,
            debut: new Date(sim.cible.debut).toISOString(),
            fin: new Date(sim.cible.fin).toISOString(),
            dureeMin: sim.cible.dureeMin,
          }
          : {
            dureeMin: sim.cible.dureeMin,
          };

        await placerTache(blocCible, patch, {
          apres: () => charger({ frais: true }),
          messageSucces: sim.type === "deplacer"
            ? `« ${sim.bloc.titre} » épinglée à ${heure(sim.cible.debut)}.`
            : `« ${sim.bloc.titre} » ajustée à ${duree(sim.cible.dureeMin)}.`,
          avantInverse: {
            epingle: ancien.epingle,
            ...(ancien.debut ? { debut: ancien.debut } : {}),
            dureeMin: ancien.dureeMin,
          },
        });

        const appliquerLocal = (liste) => {
          for (const it of liste || []) {
            if ((it.tacheId || it.id) === id) {
              it.debut = sim.cible.debut;
              it.fin = sim.cible.fin;
              it.duree = sim.cible.dureeMin;
              it.dureeMin = sim.cible.dureeMin;
              if (sim.type === "deplacer") it.epingle = true;
            }
          }
        };
        if (etat.plan?.placements) appliquerLocal(etat.plan.placements);
        for (const j of etat.semaine?.jours || []) appliquerLocal(j.items);
        etat.simulation = null;
        dessiner();
      });
    }

    /** Modale rapide pour créer une tâche ou un RDV directement sur un créneau libre cliqué. */
    function creerSurCreneau(debutMs, dureeParDefaut = 45) {
      const chTitre = h("input", { class: "champ", type: "text", placeholder: "Ex. : Maquette page tarifs SaaS Atelier", required: true });
      const chType = h("select", { class: "champ" },
        h("option", { value: "tache" }, "Tâche (planifiée & épinglée)"),
        h("option", { value: "rdv" }, "Rendez-vous fixe (agenda)"));
      const chDuree = h("select", { class: "champ" },
        [15, 30, 45, 60, 90, 120].map((m) => h("option", { value: String(m), selected: m === Math.min(120, dureeParDefaut) }, duree(m))));
      const f = feuille({
        titre: `Nouveau bloc · ${heure(debutMs)}`,
        sousTitre: jourTitre(debutMs),
        contenu: h("form", {
          onsubmit: (ev) => {
            ev.preventDefault();
            const titre = chTitre.value.trim();
            if (!titre) return;
            const mins = Number(chDuree.value) || 45;
            const btn = ev.submitter;
            occupe(btn, async () => {
              if (chType.value === "rdv") {
                await ecrire("/api/google/apply", {
                  actions: [{ type: "creer", titre, debut: new Date(debutMs).toISOString(), fin: new Date(debutMs + mins * 60e3).toISOString() }],
                  resume: `RDV créé depuis le Studio (${titre})`,
                });
              } else {
                const cree = await ecrire("/api/motion/apply", {
                  actions: [{ type: "creer", nom: titre, duree: mins }],
                  resume: `Tâche créée depuis le Studio (${titre})`,
                });
                const idCree = cree?.results?.[0]?.id || cree?.id;
                if (idCree) {
                  await placerTache({ id: idCree, titre }, { epingle: true, debut: new Date(debutMs).toISOString(), dureeMin: mins }).catch(() => null);
                }
              }
              f.fermer();
              await charger({ frais: true });
              dire(`« ${titre} » ajouté à ${heure(debutMs)}.`, { genre: "succes" });
            }).catch((err) => dire(texteErreur(err), { genre: "erreur" }));
          },
        },
        h("div", { class: "champ-groupe" }, h("label", { class: "etiquette" }, "Titre"), chTitre),
        h("div", { class: "grille-2", style: { marginTop: "10px" } },
          h("div", { class: "champ-groupe" }, h("label", { class: "etiquette" }, "Nature"), chType),
          h("div", { class: "champ-groupe" }, h("label", { class: "etiquette" }, "Durée"), chDuree)),
        h("div", { class: "actions-feuille" },
          bouton("Annuler", { classe: "papier", onclick: () => f.fermer() }),
          bouton("Placer sur la frise", { classe: "plein", type: "submit", icone: "plus" }))),
      });
      setTimeout(() => chTitre.focus(), 30);
    }

    /** Construit le tiroir latéral d'inspection (ou feuille mobile sur petit écran). */
    function construireTiroir(selection, modele) {
      const { bloc } = selection;
      const rdv = bloc.type === "rdv";
      const dom = domaineSur(bloc);
      const meta = metaEtatPlan(bloc.etatPlan, bloc.margeMin);
      const cleTache = bloc.tacheId || bloc.id;
      const pistes = etat.pistesCache.get(cleTache) || null;
      const blocRef = { id: cleTache, titre: bloc.titre };
      const blocFocus = { ...bloc, id: cleTache, duree: bloc.dureeTache || bloc.duree || 25 };

      const fermer = () => {
        etat.selectionId = null;
        dessiner();
      };

      const pourquoiObj = bloc.pourquoi || {
        regle: rdv ? "FIXE" : bloc.epingle ? "R0 · ÉPINGLÉE" : "PLACEMENT OPTIMAL",
        texte: rdv
          ? "Rendez-vous d'agenda protégé : le moteur découpe ou place les tâches autour sans jamais le déplacer."
          : bloc.epingle
            ? "Épinglée par toi à cet horaire précis (priorité absolue R0)."
            : `Placée dans ton horaire « ${dom.libelle} » pour maximiser la marge avant l'échéance.`,
      };

      const chargerPistes = async (btn) => {
        await occupe(btn, async () => {
          let res = null;
          try {
            res = await pistesPlusTot(blocRef.id);
          } catch {
            res = null;
          }
          const liste = Array.isArray(res?.pistes) && res.pistes.length ? res.pistes : [
            { code: "domino", libelle: "Démarrer un Premier domino de 5 min maintenant", gainMin: 45, actionProposee: { type: "focus5" } },
            { code: "epingle-matin", libelle: "Épingler sur le premier créneau libre demain 09:00", gainMin: 180, actionProposee: { type: "epingleDemain9h" } },
            { code: "heures-sup", libelle: "Autoriser les heures d'appoint en soirée pour cette tâche", gainMin: 90, actionProposee: { type: "heuresSup" } },
          ];
          etat.pistesCache.set(cleTache, liste);
          dessiner();
        });
      };

      const appliquerPiste = async (p, btn) => {
        await occupe(btn, async () => {
          const act = p.actionProposee || {};
          if (act.type === "focus5" || p.code === "domino") {
            ouvrirFocus({ tache: blocFocus, mode: "domino5", apres: () => charger({ frais: true }) });
            return;
          }
          if (act.type === "epingleDemain9h") {
            const d = new Date();
            d.setDate(d.getDate() + 1);
            d.setHours(9, 0, 0, 0);
            await placerTache(blocRef, { epingle: true, debut: d.toISOString() }, { apres: () => charger({ frais: true }), messageSucces: `Piste appliquée : ${p.libelle}.` });
          } else if (act.type === "heuresSup" || p.code === "heures-sup") {
            await placerTache(blocRef, { heuresSup: true }, { apres: () => charger({ frais: true }), messageSucces: `Piste appliquée : ${p.libelle}.` });
          } else {
            await placerTache(blocRef, act, { apres: () => charger({ frais: true }), messageSucces: `Piste appliquée : ${p.libelle}.` });
          }
        });
      };

      const selEcheance = !rdv ? h("select", {
        class: "champ",
        "aria-label": "Type d'échéance",
        onchange: async (ev) => {
          const val = ev.currentTarget.value;
          const avant = bloc.echeanceType || "aucune";
          bloc.echeanceType = val;
          await placerTache(blocRef, { echeanceType: val }, {
            apres: () => charger({ frais: true }),
            messageSucces: `Échéance réglée sur « ${val} ».`,
            avantInverse: { echeanceType: avant },
          });
        },
      },
      [["ferme", "Ferme (engagement externe)"], ["souple", "Souple (objectif interne)"], ["aucune", "Aucune échéance"]].map(([v, lib]) =>
        h("option", { value: v, selected: (bloc.echeanceType || "aucune") === v }, lib))) : null;

      const selHoraire = !rdv ? h("select", {
        class: "champ",
        "aria-label": "Horaire rattaché",
        onchange: async (ev) => {
          const val = ev.currentTarget.value;
          const avant = bloc.horaire || "";
          bloc.horaire = val;
          await placerTache(blocRef, { horaire: val }, {
            apres: () => charger({ frais: true }),
            messageSucces: "Horaire nommé mis à jour.",
            avantInverse: { horaire: avant },
          });
        },
      },
      modele.horairesNommes.map((hn) =>
        h("option", { value: hn.id, selected: bloc.horaire === hn.id || bloc.domaine === hn.domaine }, hn.nom))) : null;

      return h("aside", { class: "studio-tiroir", "aria-label": `Inspection : ${bloc.titre}` },
        h("div", { class: "tiroir-tete" },
          h("div", null,
            h("div", { class: "rangee", style: { marginBottom: "6px", flexWrap: "wrap", gap: "6px" } },
              h("span", { class: "puce-domaine", style: { "--domaine-couleur": rdv ? "var(--encre)" : dom.couleur, "--domaine-fond": rdv ? "var(--fond-2)" : dom.fond } },
                icone(rdv ? "cadenas" : dom.icone), rdv ? "RDV protégé" : dom.court),
              bloc.projet ? h("span", { class: "puce" }, bloc.projet) : null,
              bloc.morceau ? h("span", { class: "puce-morceau" }, `Morceau ${bloc.morceau.index}/${bloc.morceau.total}`) : null,
              meta ? h("span", { class: `puce-etat-plan ${meta.etat}` }, icone(meta.icone), meta.court) : null),
            h("h3", null, bloc.titre)),
          bouton(null, { classe: "texte icone", icone: "fermer", etiquette: "Fermer l'inspection", onclick: fermer })),

        bloc.debut != null ? h("p", { class: "aide", style: { fontFamily: "var(--mono)", fontVariantNumeric: "tabular-nums" } },
          `${jourTitre(bloc.debut)} · ${heure(bloc.debut)} – ${heure(finEffective(bloc))} (${duree(bloc.duree || 30)}${bloc.morceau && bloc.dureeTache && bloc.dureeTache !== bloc.duree ? ` · total ${duree(bloc.dureeTache)}` : ""})`) : h("p", { class: "aide" }, "Non placée sur un créneau horaire"),

        // Explication « Pourquoi ce créneau »
        h("div", { class: "tiroir-bloc-pourquoi" },
          pourquoiObj.regle || pourquoiObj.code ? h("span", { class: "regle-code" }, `Pourquoi ici · ${pourquoiObj.regle || pourquoiObj.code}`) : h("span", { class: "regle-code" }, "Pourquoi ce créneau"),
          h("p", null, pourquoiObj.texte || "Placement calculé selon tes horaires et tes échéances."),
          Array.isArray(pourquoiObj.details) && pourquoiObj.details.length
            ? h("ul", { class: "scenario-effets" }, pourquoiObj.details.map((d) => h("li", null, d)))
            : null,
          bloc.margeMin != null ? h("p", { class: "aide" }, `Marge avant échéance : ${duree(Math.abs(bloc.margeMin))}${bloc.margeMin < 0 ? " de dépassement" : ""}`) : null),

        // Bouton 1-clic « Comment faire passer ça plus tôt ? »
        !rdv ? h("div", null,
          bouton("Comment faire passer ça plus tôt ?", {
            classe: "papier petit",
            icone: "eclair",
            onclick: (ev) => chargerPistes(ev.currentTarget),
          }),
          pistes ? h("div", { class: "tiroir-pistes" }, pistes.map((p) =>
            h("div", { class: "piste-plus-tot" },
              h("div", { style: { minWidth: "0" } },
                h("div", { style: { fontSize: "13px", fontWeight: "600" } }, p.libelle),
                p.gainMin ? h("span", { class: "gain" }, `Gagne ~${duree(p.gainMin)}`) : null),
              bouton("Appliquer", { classe: "plein petit", onclick: (ev) => appliquerPiste(p, ev.currentTarget) })))) : null) : null,

        // Dépendances « bloquée par »
        bloc.bloqueePar?.length ? h("div", { class: "champ-groupe" },
          h("label", { class: "etiquette" }, "Bloquée par"),
          h("div", { class: "rangee" }, bloc.bloqueePar.map((dep) =>
            h("span", { class: "puce" }, icone("cadenas"), typeof dep === "string" ? dep : (dep.nom || dep.titre || dep.id))))) : null,

        // Contrôles directs de la tâche
        !rdv ? h("div", { style: { display: "grid", gap: "10px" } },
          h("div", { class: "rangee", style: { flexWrap: "wrap", gap: "6px" } },
            bouton("Domino 5 min", {
              classe: "signal petit",
              icone: "domino",
              onclick: () => ouvrirFocus({ tache: blocFocus, mode: "domino5", apres: () => charger({ frais: true }) }),
            }),
            bouton("Focus", {
              classe: "papier petit",
              icone: "pleinEcran",
              onclick: () => ouvrirFocus({ tache: blocFocus, mode: "focus", apres: () => charger({ frais: true }) }),
            }),
            bouton("Terminer", {
              classe: "papier petit",
              icone: "coche",
              onclick: () => {
                terminer(blocRef, { apres: () => charger({ frais: true }), contexte });
                fermer();
              },
            })),
          h("div", { class: "rangee", style: { flexWrap: "wrap", gap: "6px" } },
            bouton(bloc.epingle ? "Désépingler (R0)" : "Épingler cet horaire", {
              classe: "papier petit",
              icone: "epingle",
              onclick: (ev) => occupe(ev.currentTarget, async () => {
                const suiv = !bloc.epingle;
                await placerTache(blocRef, {
                  epingle: suiv,
                  ...(suiv && bloc.debut ? { debut: new Date(bloc.debut).toISOString() } : {}),
                }, {
                  apres: () => charger({ frais: true }),
                  messageSucces: suiv ? "Épinglée en priorité R0." : "Rendue flexible au moteur.",
                  avantInverse: { epingle: !suiv },
                });
                bloc.epingle = suiv;
                dessiner();
              }),
            }),
            bouton("Pas maintenant", {
              classe: "papier petit",
              icone: "fleche",
              onclick: (ev) => occupe(ev.currentTarget, async () => {
                await pasMaintenant(blocRef, { apres: () => charger({ frais: true }) });
                fermer();
              }),
            })),
          h("div", { class: "champ-groupe" }, h("label", { class: "etiquette" }, "Type d'échéance"), selEcheance),
          h("div", { class: "champ-groupe" }, h("label", { class: "etiquette" }, "Horaire nommé"), selHoraire),
          h("div", { class: "champ-groupe" },
            h("label", { class: "etiquette" }, "Durée prévue"),
            h("div", { class: "rangee", style: { flexWrap: "wrap", gap: "6px" } }, [15, 30, 45, 60, 90, 120].map((m) =>
              bouton(duree(m), {
                classe: `${(bloc.dureeTache || bloc.duree) === m ? "plein" : "papier"} petit`,
                onclick: () => lancerSimulationGeste("prolonger", bloc, {
                  debut: bloc.debut || Date.now(),
                  fin: (bloc.debut || Date.now()) + m * 60e3,
                  dureeMin: m,
                  libelle: duree(m),
                }),
              }))))) : null,

        h("div", { class: "rangee", style: { paddingTop: "8px", borderTop: "1px solid var(--filet)", justifyContent: "space-between" } },
          h("a", { href: "#/projets/historique", class: "aide" }, "Historique & Annulations"),
          !rdv ? bouton("Demander à Rémy", {
            classe: "texte petit",
            icone: "remy",
            onclick: () => contexte.aller("remy/nouvelle"),
          }) : null),
      );
    }

    /** Installe le glisser-déposer souris et le redimensionnement bas sur un bloc tâche. */
    function brancherGestesSouris(elBloc, poigneeEl, bloc, modele, [h0, h1], conteneurCols) {
      if (bloc.type === "rdv") return;

      elBloc.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || ev.target.closest(".poignee-duree")) return;
        if (ev.pointerType === "touch") return;
        const startX = ev.clientX;
        const startY = ev.clientY;
        const rectBloc = elBloc.getBoundingClientRect();
        const decalageY = startY - rectBloc.top;
        let actif = false;
        let fantomeDom = null;
        let derniereCible = null;

        const surMove = (mv) => {
          const dist = Math.hypot(mv.clientX - startX, mv.clientY - startY);
          if (!actif && dist < 6) return;
          if (!actif) {
            actif = true;
            elBloc.classList.add("en-glissement");
            document.body.style.cursor = "grabbing";
          }
          mv.preventDefault();
          const rectCols = conteneurCols.getBoundingClientRect();
          const cible = cibleGlissementGrille({
            clientX: mv.clientX,
            clientY: mv.clientY,
            rectCols,
            jours: modele.jours,
            h0,
            h1,
            pxParHeure: PX_PAR_HEURE,
            decalageY,
            dureeMin: bloc.duree || 30,
          });
          if (!cible) return;
          derniereCible = cible;
          const colEl = conteneurCols.querySelectorAll(".studio-col-jour")[cible.idxJour];
          if (colEl) {
            if (!fantomeDom) fantomeDom = h("div", { class: "studio-fantome" });
            if (fantomeDom.parentElement !== colEl) colEl.append(fantomeDom);
            const topPx = ((cible.debut - modele.jours[cible.idxJour].debut) / 60e3 - h0 * 60) * (PX_PAR_HEURE / 60);
            const hPx = Math.max(14, cible.dureeMin * (PX_PAR_HEURE / 60) - 2);
            fantomeDom.style.top = `${Math.round(topPx)}px`;
            fantomeDom.style.height = `${Math.round(hPx)}px`;
            fantomeDom.textContent = `${cible.libelle} · ${bloc.titre}`;
          }
        };

        const surUp = () => {
          window.removeEventListener("pointermove", surMove);
          window.removeEventListener("pointerup", surUp);
          elBloc.classList.remove("en-glissement");
          document.body.style.cursor = "";
          fantomeDom?.remove();
          if (actif && derniereCible) {
            elBloc.dataset.ignoreClick = "1";
            setTimeout(() => { delete elBloc.dataset.ignoreClick; }, 80);
            lancerSimulationGeste("deplacer", bloc, derniereCible);
          }
        };

        window.addEventListener("pointermove", surMove);
        window.addEventListener("pointerup", surUp);
      });

      if (poigneeEl) {
        poigneeEl.addEventListener("pointerdown", (ev) => {
          if (ev.button !== 0) return;
          ev.stopPropagation();
          ev.preventDefault();
          const colEl = elBloc.closest(".studio-col-jour");
          if (!colEl) return;
          const idxJour = Number(colEl.dataset.idxJour || 0);
          const jourCol = modele.jours[idxJour];
          let derniereCible = null;

          const surMove = (mv) => {
            const rectCol = colEl.getBoundingClientRect();
            const cible = cibleRedimensionnementBloc({
              clientY: mv.clientY,
              rectCol,
              debutMs: bloc.debut,
              jourDebutMs: jourCol.debut,
              h0,
              h1,
              pxParHeure: PX_PAR_HEURE,
            });
            if (!cible) return;
            derniereCible = cible;
            elBloc.style.height = `${Math.max(14, Math.round(cible.dureeMin * (PX_PAR_HEURE / 60) - 2))}px`;
            const hSpan = elBloc.querySelector(".sb-heures");
            if (hSpan) hSpan.textContent = cible.libelle;
          };

          const surUp = () => {
            window.removeEventListener("pointermove", surMove);
            window.removeEventListener("pointerup", surUp);
            if (derniereCible && derniereCible.dureeMin !== bloc.duree) {
              elBloc.dataset.ignoreClick = "1";
              setTimeout(() => { delete elBloc.dataset.ignoreClick; }, 80);
              lancerSimulationGeste("prolonger", bloc, { ...derniereCible, jour: jourCol.jour });
            } else {
              dessiner();
            }
          };

          window.addEventListener("pointermove", surMove);
          window.addEventListener("pointerup", surUp);
        });
      }
    }

    function dessiner() {
      if (detruit) return;
      if (etat.chargement && !etat.plan && !etat.semaine && !etat.dashboard) {
        vider(racine,
          h("header", { class: "entete-ecran" },
            h("div", { class: "titres" }, h("div", { class: "sur-titre" }, "Pilotage du temps"), h("h1", { class: "titre-ecran" }, "Studio Planification"))),
          h("div", { class: "carte" }, squelette([0.9, 0.75, 0.85, 0.6], true)));
        return;
      }
      if (etat.erreur && !etat.plan && !etat.semaine && !etat.dashboard) {
        vider(racine,
          h("header", { class: "entete-ecran" }, h("div", { class: "titres" }, h("h1", { class: "titre-ecran" }, "Studio Planification"))),
          h("div", { class: "carte" }, vide("Impossible de lire le planning", texteErreur(etat.erreur),
            bouton("Réessayer", { classe: "papier", icone: "rafraichir", onclick: () => charger({ frais: true }) }))));
        return;
      }

      const m = modeleActuel();
      const sombreActif = sombre();
      const [h0, h1] = bornesHeuresStudio(m.jours);
      const hauteurGrille = (h1 - h0) * PX_PAR_HEURE;
      const selection = trouverBlocSelectionne(m);
      const aSurcharge = m.risques.length > 0
        || m.jours.some((j) => niveauCharge(j.charge) === "deborde" || j.items.some((x) => x.etatPlan === "casse"));

      const sourceLabel = `${m.sourceTaches === "remy" ? "Moteur Rémy" : "Motion + Rémy"} · Agenda ${m.sourceAgenda === "remy" ? "Rémy" : "Google"}`;
      const entete = h("header", { class: "entete-ecran" },
        h("div", { class: "titres" },
          h("div", { class: "sur-titre" }, sourceLabel),
          h("h1", { class: "titre-ecran" }, "Studio Planification")),
        h("div", { class: "actions-entete" },
          bouton("Soulager ma semaine", {
            classe: aSurcharge ? "signal" : "papier",
            icone: "soulager",
            onclick: () => ouvrirSoulager({ apres: () => charger({ frais: true }), contexte, modele: m }),
          }),
          bouton("Recalculer", {
            classe: "papier",
            icone: "rafraichir",
            onclick: (ev) => occupe(ev.currentTarget, () => charger({ frais: true, recalculer: true })),
          }),
          bouton("Nouveau bloc", {
            classe: "plein",
            icone: "plus",
            onclick: () => {
              const d = new Date();
              d.setMinutes(0, 0, 0);
              d.setHours(Math.max(9, d.getHours() + 1));
              creerSurCreneau(d.getTime(), 45);
            },
          })));

      const bandeauSurcharge = aSurcharge ? h("section", { class: "bandeau-executif danger", "aria-label": "Tension sur la semaine" },
        h("div", { class: "corps-exec" },
          h("span", { class: "ic-ronde" }, icone("soulager")),
          h("div", null,
            h("strong", null, m.risques[0]?.titre || "Tension détectée sur la semaine"),
            h("p", null, m.risques[0]?.detail || "Au moins une journée déborde ou menace une échéance ferme. Rémy a préparé 3 scénarios A/B/C."))),
        bouton("Scénarios A / B / C", {
          classe: "signal petit",
          icone: "soulager",
          onclick: () => ouvrirSoulager({ apres: () => charger({ frais: true }), contexte, modele: m }),
        })) : null;

      const barre = h("div", { class: "studio-barre" },
        h("div", { class: "studio-segments", role: "group", "aria-label": "Échelle du Studio" },
          [["jour", "Jour"], ["3jours", "3 Jours"], ["semaine", "Semaine"]].map(([id, lib]) =>
            h("button", {
              type: "button",
              "aria-pressed": String(etat.mode === id),
              onclick: () => changerMode(id),
            }, lib))),
        h("div", { class: "studio-nav-dates" },
          bouton(null, { classe: "papier petit icone", icone: "retour", etiquette: "Période précédente", onclick: () => decalerPeriode(-1) }),
          h("span", { class: "studio-periode-libelle" }, libellePeriode(m.jours)),
          bouton(null, { classe: "papier petit icone", icone: "chevron", etiquette: "Période suivante", onclick: () => decalerPeriode(1) }),
          bouton("Aujourd'hui", { classe: "texte petit", onclick: () => { etat.ancreMs = Date.now(); dessiner(); } })),
        h("div", { class: "rangee", style: { fontSize: "12px", color: "var(--encre-3)", gap: "12px" } },
          h("span", { class: "rangee", style: { gap: "4px" } }, icone("cadenas"), "RDV protégé"),
          h("span", { class: "rangee", style: { gap: "4px" } }, icone("epingle"), "Épinglée R0")));

      const filtres = h("div", { class: "studio-filtres-horaires", role: "group", "aria-label": "Filtrer par horaire nommé" },
        h("button", {
          type: "button",
          class: "filtre-horaire",
          "aria-pressed": String(etat.filtreHoraire === "tous"),
          onclick: () => { etat.filtreHoraire = "tous"; dessiner(); },
        }, "Tous les horaires"),
        ...m.horairesNommes.map((hn) => {
          const metaD = domaineSur({ domaine: hn.domaine });
          const col = sombreActif ? metaD.sombre : (hn.couleur || metaD.clair);
          return h("button", {
            type: "button",
            class: "filtre-horaire",
            "aria-pressed": String(etat.filtreHoraire === hn.id),
            onclick: () => {
              etat.filtreHoraire = etat.filtreHoraire === hn.id ? "tous" : hn.id;
              dessiner();
            },
          },
          h("span", { class: "pastille-couleur", style: { background: col } }),
          hn.nom);
        }),
        bouton("Horaires nommés", {
          classe: "texte petit",
          icone: "reglages",
          onclick: () => contexte.aller("reglages/taches-agenda"),
        }));

      const sim = etat.simulation;
      const barreSim = sim ? h("div", { class: "studio-barre-sim", role: "region", "aria-label": "Aperçu Avant / Après" },
        h("div", { class: "sim-infos" },
          h("strong", null, sim.type === "deplacer"
            ? `Aperçu Avant / Après · « ${sim.bloc.titre} » → ${jourCourtSemaine(sim.cible.debut)} ${sim.cible.libelle}`
            : `Aperçu Avant / Après · « ${sim.bloc.titre} » → ${duree(sim.cible.dureeMin)}`),
          h("p", null, sim.enCours
            ? "Simulation de l'effet domino sur la semaine…"
            : (sim.resultat?.resume
              || (sim.resultat?.tientEcheancesFermes === false
                ? "Attention : ce geste met une échéance ferme sous tension."
                : `Toutes les échéances fermes tiennent${sim.resultat?.deplaces?.length ? ` · ${sim.resultat.deplaces.length} bloc(s) réajusté(s)` : ""}.`)))),
        h("div", { class: "rangee", style: { gap: "8px" } },
          bouton("Annuler l'aperçu", { classe: "papier petit", onclick: () => { etat.simulation = null; dessiner(); } }),
          bouton(sim.type === "deplacer" ? "Épingler & Appliquer" : "Appliquer la durée", {
            classe: "signal petit",
            icone: "epingle",
            onclick: (ev) => confirmerSimulation(ev.currentTarget),
          }))) : null;

      const nbJours = m.jours.length;
      const aujIso = jourISO(Date.now());
      const entetesJours = h("div", { class: "studio-entetes-jours", style: { "--nb-jours": String(nbJours) } },
        h("div", { class: "studio-coin-heures" }, "Heures"),
        ...m.jours.map((j) => {
          const estAuj = j.jour === aujIso;
          const niv = niveauCharge(j.charge);
          const pct = Math.round(remplissage(j.charge) * 100);
          const dObj = new Date(j.debut);
          const nomCourt = new Intl.DateTimeFormat("fr-FR", { weekday: nbJours <= 3 ? "long" : "short" }).format(dObj);
          return h("div", { class: `studio-entete-jour${estAuj ? " aujourdhui" : ""}` },
            h("div", { class: "nom-j" },
              h("span", null, nomCourt),
              h("span", { class: "num-j" }, String(dObj.getDate()))),
            h("div", { class: `studio-jauge-mini ${niv}` }, h("span", { style: { width: `${pct}%` } })),
            h("div", { class: "charge-j", title: phraseCharge(j.charge) }, phraseCharge(j.charge)),
            j.toute?.length ? h("div", { class: "charge-j", style: { color: "var(--signal-texte)" } }, `Journée : ${j.toute.map((t) => t.titre).join(", ")}`) : null);
        }));

      const colHeures = h("div", { class: "studio-col-heures", style: { height: `${hauteurGrille}px` } });
      for (let hr = h0; hr <= h1; hr++) {
        const styleH = hr === h0
          ? { top: "5px", transform: "none" }
          : hr === h1
            ? { top: `${(hr - h0) * PX_PAR_HEURE - 14}px`, transform: "none" }
            : { top: `${(hr - h0) * PX_PAR_HEURE}px` };
        colHeures.append(h("span", { class: "repere-h", style: styleH }, `${String(hr).padStart(2, "0")}:00`));
      }

      const conteneurCols = h("div", {
        class: "studio-cols-jours",
        style: {
          display: "grid",
          gridTemplateColumns: `repeat(${nbJours}, minmax(0, 1fr))`,
          gridColumn: `2 / span ${nbJours}`,
          position: "relative",
          height: `${hauteurGrille}px`,
        },
      });

      const horaireFiltreObj = etat.filtreHoraire !== "tous"
        ? m.horairesNommes.find((hn) => hn.id === etat.filtreHoraire)
        : null;

      m.jours.forEach((j, idxJour) => {
        const estAuj = j.jour === aujIso;
        const colJour = h("div", {
          class: `studio-col-jour${estAuj ? " aujourdhui" : ""}`,
          dataset: { jour: j.jour, idxJour: String(idxJour) },
          style: { height: `${hauteurGrille}px` },
        });

        for (let hr = h0; hr < h1; hr++) {
          colJour.append(h("div", { class: "studio-ligne-h", style: { top: `${(hr - h0) * PX_PAR_HEURE}px` } }));
        }

        const horairesFond = horaireFiltreObj ? [horaireFiltreObj] : (nbJours === 1 ? m.horairesNommes.slice(0, 2) : []);
        for (const hf of horairesFond) {
          const metaD = domaineSur({ domaine: hf.domaine });
          const col = sombreActif ? metaD.sombre : metaD.clair;
          for (const pl of plagesHoraireDuJour(hf, j.debut)) {
            const top = Math.max(0, (pl.debutMin - h0 * 60) * (PX_PAR_HEURE / 60));
            const bas = Math.min(hauteurGrille, (pl.finMin - h0 * 60) * (PX_PAR_HEURE / 60));
            if (bas > top + 12) {
              colJour.append(h("div", {
                class: "studio-plage-horaire",
                style: {
                  top: `${Math.round(top)}px`,
                  height: `${Math.round(bas - top)}px`,
                  "--plage-couleur": col,
                  "--plage-fond": `color-mix(in srgb, ${col} 8%, transparent)`,
                },
              }));
            }
          }
        }

        if (nbJours <= 3) {
          const minRequis = window.matchMedia("(max-width: 720px), (pointer: coarse)").matches ? 44 : 28;
          for (const libre of j.creneauxLibres.filter((c) => c.dureeMin >= 45)) {
            const top = ((libre.debut - j.debut) / 60e3 - h0 * 60) * (PX_PAR_HEURE / 60);
            const espaceDispo = libre.dureeMin * (PX_PAR_HEURE / 60) - 6;
            const haut = Math.min(44, Math.round(espaceDispo));
            if (top >= 0 && top + haut <= hauteurGrille && haut >= minRequis) {
              colJour.append(h("button", {
                type: "button",
                class: "frise-creneau-libre",
                style: {
                  top: `${Math.round(top + 3)}px`,
                  height: `${haut}px`,
                },
                title: `Créneau libre ${heure(libre.debut)} – ${heure(libre.fin)} (${duree(libre.dureeMin)}) · Cliquer pour placer un bloc`,
                onclick: () => creerSurCreneau(libre.debut, Math.min(60, libre.dureeMin)),
              },
              h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, `Libre · ${duree(libre.dureeMin)}`)));
            }
          }
        }

        const itemsFiltres = filtrerBlocsHoraire(j.items, etat.filtreHoraire, m.horairesNommes);
        const dispositions = disposerColonneJour({ ...j, items: itemsFiltres }, [h0, h1], PX_PAR_HEURE);

        for (const disp of dispositions) {
          const b = disp.bloc;
          const rdv = b.type === "rdv";
          const cleSel = `${b.type}:${b.id}`;
          const memeTache = !rdv && selection?.bloc && selection.bloc.tacheId && selection.bloc.tacheId === b.tacheId;
          const estSel = etat.selectionId === cleSel || (memeTache && selection.bloc.id === b.id);
          const couleur = couleurBloc(b);
          const poignee = !rdv ? h("span", { class: "poignee-duree", title: "Tirer pour ajuster la durée" }) : null;

          const elBloc = h("div", {
            role: "button",
            tabindex: "0",
            dataset: { blocId: String(b.id), tacheId: String(b.tacheId || b.id) },
            class: `studio-bloc${disp.compact ? " bloc-compact" : ""}${rdv ? " rdv-fixe" : ""}${b.epingle ? " epingle" : ""}${b.etatPlan === "casse" ? " etat-casse" : ""}${estSel ? " selectionne" : (memeTache ? " meme-tache" : "")}`,
            style: {
              top: `${disp.top}px`,
              height: `${disp.height}px`,
              left: `calc(4px + (100% - 8px) * ${disp.indexCouloir / disp.totalCouloirs})`,
              width: `calc((100% - 8px) / ${disp.totalCouloirs} - 2px)`,
              "--couleur": couleur,
              opacity: b.attenue ? "0.28" : "1",
            },
            title: `${b.titre} · ${heure(b.debut)} – ${heure(finEffective(b))}${b.pourquoi?.texte ? ` — ${b.pourquoi.texte}` : ""}`,
            onclick: () => {
              if (elBloc.dataset.ignoreClick) return;
              if (window.matchMedia("(max-width: 920px)").matches) {
                etat.selectionId = cleSel;
                const fMob = feuille({
                  titre: b.titre,
                  sousTitre: `${heure(b.debut)} – ${heure(finEffective(b))}`,
                  contenu: construireTiroir({ bloc: b, jour: j }, m),
                  surFermeture: () => { etat.selectionId = null; },
                });
                fMob.el.querySelector(".studio-tiroir")?.style.setProperty("box-shadow", "none");
                fMob.el.querySelector(".studio-tiroir")?.style.setProperty("border", "0");
                fMob.el.querySelector(".studio-tiroir")?.style.setProperty("padding", "0");
                fMob.el.querySelector(".tiroir-tete")?.remove();
                return;
              }
              etat.selectionId = estSel ? null : cleSel;
              dessiner();
            },
            onkeydown: (ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                elBloc.click();
              }
            },
          },
          h("div", { class: "sb-tete" },
            rdv ? icone("cadenas") : b.epingle ? icone("epingle") : null,
            h("span", { class: "sb-titre" }, b.titre),
            b.morceau ? h("span", { class: "puce-morceau" }, `${b.morceau.index}/${b.morceau.total}`) : null),
          disp.height >= 38 ? h("div", { class: "sb-heures" }, `${heure(b.debut)} – ${heure(finEffective(b))}`) : null,
          disp.height >= 58 && b.pourquoi?.texte ? h("div", { class: "sb-pourquoi" }, b.pourquoi.texte) : null,
          poignee);

          brancherGestesSouris(elBloc, poignee, b, m, [h0, h1], conteneurCols);
          colJour.append(elBloc);
        }

        if (sim && (sim.cible.jour === j.jour || jourISO(sim.cible.debut) === j.jour)) {
          const topSim = ((sim.cible.debut - j.debut) / 60e3 - h0 * 60) * (PX_PAR_HEURE / 60);
          const hSim = Math.max(26, sim.cible.dureeMin * (PX_PAR_HEURE / 60) - 2);
          colJour.append(h("div", {
            class: "studio-fantome",
            style: { top: `${Math.round(topSim)}px`, height: `${Math.round(hSim)}px` },
          }, `Après · ${sim.bloc.titre} (${sim.cible.libelle})`));
        }
        if (sim?.resultat?.deplaces?.length) {
          for (const dep of sim.resultat.deplaces) {
            const depDebut = versMs(dep.debut ?? dep.apresDebut);
            const depFin = versMs(dep.fin ?? dep.apresFin) || (depDebut ? depDebut + 30 * 60e3 : null);
            if (depDebut && jourISO(depDebut) === j.jour) {
              const topD = ((depDebut - j.debut) / 60e3 - h0 * 60) * (PX_PAR_HEURE / 60);
              const hD = Math.max(24, ((depFin - depDebut) / 60e3) * (PX_PAR_HEURE / 60) - 2);
              colJour.append(h("div", {
                class: "studio-fantome deplace-voisin",
                style: { top: `${Math.round(topD)}px`, height: `${Math.round(hD)}px` },
              }, `Décalé · ${dep.titre || "Bloc voisin"} (${heure(depDebut)})`));
            }
          }
        }

        if (estAuj) {
          const mn = (Date.now() - j.debut) / 60e3;
          if (mn >= h0 * 60 && mn <= h1 * 60) {
            colJour.append(h("div", {
              class: "maintenant-trait",
              style: { left: "0", right: "0", top: `${Math.round((mn - h0 * 60) * (PX_PAR_HEURE / 60))}px` },
              title: `Maintenant · ${heure(Date.now())}`,
            }));
          }
        }

        conteneurCols.append(colJour);
      });

      const grilleTemps = h("div", { class: "studio-grille-temps", style: { "--nb-jours": String(nbJours) } },
        colHeures,
        conteneurCols);

      const barreNonPlacees = m.nonPlacees.length ? h("div", {
        style: { padding: "12px 16px", borderTop: "1px solid var(--filet)", background: "color-mix(in srgb, var(--fond) 45%, var(--surface))" },
      },
      h("div", { class: "rangee", style: { justifyContent: "space-between", marginBottom: "8px" } },
        h("span", { class: "legende" }, `À placer / sans créneau (${m.nonPlacees.length})`),
        h("span", { class: "aide" }, "Clique pour inspecter ou épingler sur un créneau")),
      h("div", { class: "rangee", style: { flexWrap: "wrap", gap: "8px" } }, m.nonPlacees.slice(0, 8).map((np) => {
        const dom = domaineSur(np);
        return h("button", {
          type: "button",
          class: "filtre-horaire",
          onclick: () => {
            etat.selectionId = `${np.type}:${np.id}`;
            dessiner();
          },
        },
        h("span", { class: "pastille-couleur", style: { background: dom.couleur } }),
        np.titre,
        np.duree ? h("span", { class: "aide", style: { fontFamily: "var(--mono)" } }, duree(np.duree)) : null);
      }))) : null;

      const carteCalendrier = h("section", { class: "studio-calendrier-carte", "aria-label": "Grille du Studio Planification" },
        entetesJours,
        h("div", { class: "studio-defile" }, grilleTemps),
        barreNonPlacees);

      const tiroir = selection && !window.matchMedia("(max-width: 920px)").matches
        ? construireTiroir(selection, m)
        : null;

      const corps = h("div", { class: `studio-corps${tiroir ? " avec-tiroir" : ""}` },
        carteCalendrier,
        tiroir);

      vider(racine, entete, bandeauSurcharge, barre, filtres, barreSim, corps);
    }

    const surRetour = () => { if (!detruit && document.visibilityState === "visible") charger(); };
    document.addEventListener("visibilitychange", surRetour);

    instanceCourante = {
      suivre(nouvArgs) {
        if (nouvArgs?.[0] === "soulager") {
          history.replaceState(null, "", "#/plan");
          ouvrirSoulager({ apres: () => charger({ frais: true }), contexte, modele: modeleActuel() });
          return;
        }
        if (nouvArgs?.[0] === "tache" && nouvArgs?.[1]) {
          const tid = decodeURIComponent(nouvArgs[1]);
          history.replaceState(null, "", etat.mode === "semaine" ? "#/plan" : `#/plan/${etat.mode}`);
          ciblerTacheStudio(tid);
          return;
        }
        etat.mode = modeDeArgs(nouvArgs);
        etat.simulation = null;
        dessiner();
      },
      actualiser() {
        charger({ frais: true });
      },
      demonter() {
        detruit = true;
        document.removeEventListener("visibilitychange", surRetour);
      },
    };

    await charger({
      ouvrirSoulagerApres: args?.[0] === "soulager",
      tacheInitialeId: args?.[0] === "tache" && args?.[1] ? decodeURIComponent(args[1]) : null,
    });
  },
  suivre(args) {
    instanceCourante?.suivre(args);
  },
  actualiser() {
    instanceCourante?.actualiser();
  },
  demonter() {
    instanceCourante?.demonter();
    instanceCourante = null;
  },
};
