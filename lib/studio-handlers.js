// Handlers HTTP du Studio Rémy, de la bascule réversible Motion/Google,
// du flux `.ics`, du Focus/Domino, de l'Incubateur, des Listes rapides et de l'Autonomie.

import { sendJSON, readJSON, sameOrigin, securityHeaders } from "./http.js";
import { requireAuth } from "./auth.js";
import { appliquer, ErreurEcriture } from "./ecriture.js";
import * as sources from "./sources.js";
import { appliquerActions } from "./taches.js";
import { applyActions } from "./motion.js";
import { listerHorairesNommes, enregistrerHorairesNommes } from "./horaires-remy.js";
import {
  planCourant,
  recalculer,
  simulerPlan,
  passerPlusTot,
  soulagerSemaine,
  placementsCourantsMap,
} from "./plan.js";
import {
  apercuBasculeMotion,
  reprendreDepuisMotion,
  defaireBasculeMotion,
  apercuBasculeGoogle,
  reprendreDepuisGoogle,
  defaireBasculeGoogle,
} from "./bascule.js";
import {
  lireJetonIcs,
  tournerJetonIcs,
  verifierJetonIcs,
  genererFluxIcs,
} from "./agenda-remy.js";
import {
  focusActif,
  demarrerFocus,
  prolongerFocus,
  terminerFocus,
  statsCalibration,
  listerIncubateur,
  ajouterIncubateur,
  promouvoirIncubateur,
  supprimerIncubateur,
  ajouterArticlesRapides,
  modifierArticleRapide,
  supprimerArticleRapide,
  lireAutonomie,
  modifierAutonomie,
} from "./productivite.js";
import * as carnet from "./carnet.js";

function repondreErreur(res, err, codeDefaut = "studio") {
  if (err instanceof ErreurEcriture) {
    return sendJSON(res, err.statut, { error: err.code, message: err.message });
  }
  if (err instanceof carnet.ErreurCarnet || Number.isInteger(err?.statut)) {
    return sendJSON(res, err.statut, { error: err.code || codeDefaut, message: err.message });
  }
  console.error(`Erreur ${codeDefaut} :`, err);
  return sendJSON(res, 500, { error: codeDefaut, message: err?.message || "Erreur serveur" });
}

const origineAppareil = (req, base = "tap") =>
  `${base}${req.appareil ? ` · ${req.appareil.nom}` : ""}`;

// ============================================================================
// 1. PLAN & STUDIO (`GET/POST /api/plan/*`, `PUT /api/taches/:id/place`, `GET /api/taches/:id/passer-plus-tot`)
// ============================================================================

export async function getPlan(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    const url = new URL(req.url, "http://local");
    const forcer = url.searchParams.get("frais") === "1";
    const plan = await planCourant({ forcer, maintenant: Date.now() });
    return sendJSON(res, 200, plan);
  } catch (err) {
    return repondreErreur(res, err, "plan");
  }
}

export async function postRecalculerPlan(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const declencheur = String(body?.declencheur || "recalcul demandé").slice(0, 140);
    const plan = await recalculer(declencheur, { maintenant: Date.now() });
    return sendJSON(res, 200, plan);
  } catch (err) {
    return repondreErreur(res, err, "plan");
  }
}

export async function postSimulerPlan(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) ac.abort();
  });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const sim = await simulerPlan(body || {}, { maintenant: Date.now(), signal: ac.signal });
    return sendJSON(res, 200, sim);
  } catch (err) {
    if (err?.code === "ANNULE" || err?.code === "REMPLACEE") {
      if (!res.headersSent) return sendJSON(res, 499, { ok: false, annule: true, message: err.message });
      return;
    }
    return repondreErreur(res, err, "simulation");
  }
}

export async function getPasserPlusTot(req, res, id) {
  if (!requireAuth(req, res)) return;
  try {
    const url = new URL(req.url, "http://local");
    const finAvant = url.searchParams.get("finAvant") || null;
    const r = await passerPlusTot(decodeURIComponent(id), { finAvant, maintenant: Date.now() });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "passer_plus_tot");
  }
}

export async function getSoulagerPlan(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    const r = await soulagerSemaine({ maintenant: Date.now() });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "soulager");
  }
}

export async function postAppliquerSoulager(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    let actions = Array.isArray(body?.actions) ? body.actions : null;
    let titreScenario = body?.titre || "Allègement de la semaine";

    if (!actions?.length && (body?.scenarioId || body?.etiquette)) {
      const etat = await soulagerSemaine({ maintenant: Date.now() });
      const cible = (etat.scenarios || []).find(
        (s) =>
          s.id === body.scenarioId ||
          String(s.etiquette || "").toUpperCase() === String(body.etiquette || body.scenarioId || "").toUpperCase(),
      );
      if (!cible) {
        return sendJSON(res, 404, { error: "soulager", message: "Scénario d'allègement introuvable ou devenu obsolète." });
      }
      actions = cible.actions;
      titreScenario = `Scénario ${cible.etiquette} · ${cible.titre}`;
    }

    if (!Array.isArray(actions) || !actions.length) {
      return sendJSON(res, 400, { error: "soulager", message: "Précise `scenarioId` (ou `actions`) à appliquer." });
    }

    const r = await appliquer({
      source: "motion",
      origine: origineAppareil(req, "soulager"),
      idCommande: typeof body?.idCommande === "string" ? body.idCommande : null,
      resume: String(titreScenario).slice(0, 200),
      actions,
      executer: async (lot) => {
        const placementsActuels = placementsCourantsMap();
        // Les actions `place` ou le mode natif Rémy passent par `appliquerActions` (100 % annulable)
        if (sources.sourceTachesActive() === "remy" || lot.every((a) => a?.type === "place")) {
          return appliquerActions(lot, { placementsActuels });
        }
        const resultats = [];
        for (const a of lot) {
          if (a?.type === "place") {
            const [rp] = appliquerActions([a], { placementsActuels });
            resultats.push(rp);
          } else {
            const [rm] = await applyActions([a]);
            resultats.push(rm);
          }
        }
        return resultats;
      },
    });

    const promessePlan = recalculer(titreScenario).catch(() => null);
    const plan = await Promise.race([
      promessePlan,
      new Promise((resolve) => {
        const t = setTimeout(() => resolve(null), 90);
        t.unref?.();
      }),
    ]);
    return sendJSON(res, 200, { ...r, plan });
  } catch (err) {
    return repondreErreur(res, err, "soulager");
  }
}

export async function putPlaceTache(req, res, idBrut) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const id = decodeURIComponent(idBrut);
    const body = (await readJSON(req).catch(() => null)) || {};
    const clesValides = [
      "epingle",
      "debut",
      "fin",
      "pasMaintenant",
      "horaire",
      "echeanceType",
      "echeance_type",
      "heuresSup",
      "heures_sup",
      "dureeMin",
      "duree_min",
    ];
    if (!clesValides.some((k) => Object.prototype.hasOwnProperty.call(body, k))) {
      return sendJSON(res, 400, {
        error: "place",
        message: "Précise au moins un champ parmi epingle, debut, pasMaintenant, horaire, echeanceType, heuresSup, dureeMin.",
      });
    }

    const aDebutOuFin = body.debut !== undefined || body.fin !== undefined;
    const epingleNormalisee =
      (body.epingle === true && aDebutOuFin) || (body.epingle === undefined && body.debut !== undefined)
        ? { debut: body.debut, ...(body.fin !== undefined ? { fin: body.fin } : {}) }
        : body.epingle;
    const aEpingle = Object.prototype.hasOwnProperty.call(body, "epingle") || body.debut !== undefined;

    const action = {
      type: "place",
      id,
      ...(aEpingle ? { epingle: epingleNormalisee } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, "pasMaintenant") ? { pasMaintenant: body.pasMaintenant } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, "horaire") ? { horaire: body.horaire } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, "echeanceType") || Object.prototype.hasOwnProperty.call(body, "echeance_type")
        ? { echeanceType: body.echeanceType ?? body.echeance_type }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(body, "heuresSup") || Object.prototype.hasOwnProperty.call(body, "heures_sup")
        ? { heuresSup: body.heuresSup ?? body.heures_sup }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(body, "dureeMin") || Object.prototype.hasOwnProperty.call(body, "duree_min")
        ? { dureeMin: body.dureeMin ?? body.duree_min }
        : {}),
    };

    const estEpinglePositive = Boolean(epingleNormalisee);
    const resumeAction = body.pasMaintenant
      ? "Pas maintenant"
      : estEpinglePositive
        ? "Tâche épinglée"
        : body.epingle === null || body.epingle === false
          ? "Épingle retirée"
          : "Ajustement du créneau";

    const r = await appliquer({
      source: "motion",
      origine: origineAppareil(req, "tap"),
      idCommande: typeof body.idCommande === "string" ? body.idCommande : null,
      resume: resumeAction,
      actions: [action],
      executer: async (lot) => appliquerActions(lot, { placementsActuels: placementsCourantsMap() }),
    });

    const nomTache = r.results?.[0]?.nom || id;
    const declencheur = body.pasMaintenant
      ? `« ${nomTache} » repoussée`
      : estEpinglePositive
        ? `« ${nomTache} » épinglée`
        : `${resumeAction} sur « ${nomTache} »`;
    const plan = await recalculer(declencheur).catch(() => null);
    return sendJSON(res, 200, { ...r, plan });
  } catch (err) {
    return repondreErreur(res, err, "place");
  }
}

// ============================================================================
// 2. HORAIRES NOMMÉS (`GET /api/horaires`, `PUT /api/horaires`)
// ============================================================================

export async function getHoraires(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    return sendJSON(res, 200, { horaires: listerHorairesNommes() });
  } catch (err) {
    return repondreErreur(res, err, "horaires");
  }
}

export async function putHoraires(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => null);
    const listeEntree = Array.isArray(body)
      ? body
      : Array.isArray(body?.horaires)
        ? body.horaires
        : body && typeof body === "object" && body.id
          ? [body]
          : null;
    if (!listeEntree || !listeEntree.length) {
      return sendJSON(res, 400, { error: "horaires", message: "Attendu : { horaires: [...] }" });
    }
    const horaires = enregistrerHorairesNommes(listeEntree, { remplacerTout: Boolean(body?.remplacerTout) });
    const plan = await recalculer("modification des horaires").catch(() => null);
    return sendJSON(res, 200, { ok: true, horaires, plan });
  } catch (err) {
    return repondreErreur(res, err, "horaires");
  }
}

// ============================================================================
// 3. BASCULE LECTURE SEULE MOTION & GOOGLE + FLUX `.ICS`
// ============================================================================

export async function getBasculeMotion(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    return sendJSON(res, 200, await apercuBasculeMotion());
  } catch (err) {
    return repondreErreur(res, err, "bascule_motion");
  }
}

export async function postBasculeMotion(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = await reprendreDepuisMotion({
      idCommande: body?.idCommande || null,
      basculerSource: body?.basculer !== false && body?.basculerSource !== false,
      ...(Number.isInteger(body?.maxPages) && body.maxPages > 0 ? { maxPages: body.maxPages } : {}),
    });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "bascule_motion");
  }
}

export async function postDefaireBasculeMotion(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = await defaireBasculeMotion({ importId: body?.importId || null });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "bascule_motion");
  }
}

export async function getBasculeGoogle(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    return sendJSON(res, 200, await apercuBasculeGoogle());
  } catch (err) {
    return repondreErreur(res, err, "bascule_google");
  }
}

export async function postBasculeGoogle(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = await reprendreDepuisGoogle({
      idCommande: body?.idCommande || null,
      basculerSource: body?.basculer !== false && body?.basculerSource !== false,
      relireGoogle: body?.relireGoogle ?? true,
    });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "bascule_google");
  }
}

export async function postDefaireBasculeGoogle(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = await defaireBasculeGoogle({ importId: body?.importId || null });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "bascule_google");
  }
}

export async function getAgendaIcs(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "local"}`);
    const cle = url.searchParams.get("cle") || "";
    if (!verifierJetonIcs(cle)) {
      return sendJSON(res, 401, { error: "ics_cle", message: "Clé d'agenda manquante ou révoquée." });
    }
    const inclureTaches = url.searchParams.get("taches") !== "0";
    const plan = inclureTaches ? await planCourant().catch(() => null) : null;
    const ics = genererFluxIcs({
      placements: plan?.placements || [],
      maintenant: Date.now(),
    });
    securityHeaders(res);
    res.writeHead(200, {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="remy-agenda.ics"',
      "Cache-Control": "private, no-cache, no-store",
    });
    res.end(ics);
  } catch (err) {
    return repondreErreur(res, err, "ics");
  }
}

export async function getCleIcs(req, res) {
  if (!requireAuth(req, res)) return;
  const cle = lireJetonIcs({ creerSiAbsent: true });
  return sendJSON(res, 200, {
    ok: true,
    cle,
    url: `/api/agenda.ics?cle=${encodeURIComponent(cle)}`,
  });
}

export async function postTournerCleIcs(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const cle = tournerJetonIcs();
  return sendJSON(res, 200, {
    ok: true,
    cle,
    url: `/api/agenda.ics?cle=${encodeURIComponent(cle)}`,
  });
}

// ============================================================================
// 4. FOCUS & PREMIER DOMINO 5 MIN (`GET/POST /api/focus/*`)
// ============================================================================

export async function getFocusHandler(req, res) {
  if (!requireAuth(req, res)) return;
  const maintenant = Date.now();
  return sendJSON(res, 200, {
    focusActif: focusActif({ maintenant }),
    statsCalibration: statsCalibration(),
  });
}

export async function postDemarrerFocus(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = demarrerFocus(body || {});
    await recalculer("session focus démarrée").catch(() => null);
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "focus");
  }
}

export async function postProlongerFocus(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = prolongerFocus(body || {});
    await recalculer("session focus prolongée").catch(() => null);
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "focus");
  }
}

export async function postTerminerFocus(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = terminerFocus(body || {});
    await recalculer("session focus terminée").catch(() => null);
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "focus");
  }
}

// ============================================================================
// 5. INCUBATEUR (`GET/POST/DELETE /api/incubateur*`)
// ============================================================================

export async function getIncubateur(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    const url = new URL(req.url, "http://local");
    const inclurePromus = url.searchParams.get("promus") === "1";
    const items = listerIncubateur({ inclurePromus });
    return sendJSON(res, 200, { items, elements: items });
  } catch (err) {
    return repondreErreur(res, err, "incubateur");
  }
}

export async function postIncubateur(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = (await readJSON(req).catch(() => null)) || {};
    if (body.depuisTacheId && sources.sourceTachesActive() === "remy") {
      const titreBrut = String(body.titre || body.texte || body.nom || "").replace(/\s+/g, " ").trim();
      const r = await appliquer({
        source: "motion",
        origine: origineAppareil(req, "incubateur"),
        idCommande: typeof body.idCommande === "string" ? body.idCommande : null,
        resume: `Incubateur · ${titreBrut || String(body.depuisTacheId)}`.slice(0, 200),
        actions: [
          {
            type: "incuber",
            id: String(body.depuisTacheId),
            idIdee: body.id || null,
            titre: titreBrut || null,
            note: body.note ?? body.description ?? null,
            domaine: body.domaine || body.categorieVie || body.projet || null,
            origine: body.origine || "remy",
          },
        ],
        executer: async (lot) => appliquerActions(lot),
      });
      const resInc = r.results?.[0];
      if (!resInc?.ok) {
        return sendJSON(res, 400, { error: "incubateur", message: resInc?.erreur || "Déplacement vers l'Incubateur impossible." });
      }
      const promesseRecalcul = recalculer("tâche déplacée vers l'incubateur").catch(() => null);
      await Promise.race([
        promesseRecalcul,
        new Promise((resolve) => {
          const t = setTimeout(resolve, 90);
          t.unref?.();
        }),
      ]);
      return sendJSON(res, 201, {
        ok: true,
        dejaLa: !resInc.incubateurCree,
        element: resInc.item,
        item: resInc.item,
        ledgerId: r.ledgerId,
        results: r.results,
      });
    }
    const out = ajouterIncubateur(body);
    return sendJSON(res, 201, out);
  } catch (err) {
    return repondreErreur(res, err, "incubateur");
  }
}

export async function postPromouvoirIncubateur(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    const r = promouvoirIncubateur(decodeURIComponent(id), body || {});
    await recalculer("idée promue depuis l'incubateur").catch(() => null);
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreErreur(res, err, "incubateur");
  }
}

export async function deleteIncubateur(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    return sendJSON(res, 200, supprimerIncubateur(decodeURIComponent(id)));
  } catch (err) {
    return repondreErreur(res, err, "incubateur");
  }
}

// ============================================================================
// 6. LISTES & ARTICLES MULTI-SAISIE (`POST/PATCH/DELETE /api/listes/articles*`)
// ============================================================================

export async function postArticlesListe(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    return sendJSON(res, 200, ajouterArticlesRapides(body || {}));
  } catch (err) {
    return repondreErreur(res, err, "listes");
  }
}

export async function patchArticleListe(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    return sendJSON(res, 200, modifierArticleRapide(decodeURIComponent(id), body || {}));
  } catch (err) {
    return repondreErreur(res, err, "listes");
  }
}

export async function deleteArticleListe(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    return sendJSON(res, 200, supprimerArticleRapide(decodeURIComponent(id)));
  } catch (err) {
    return repondreErreur(res, err, "listes");
  }
}

// ============================================================================
// 7. AUTONOMIE APPRISE (`GET/PUT /api/autonomie`)
// ============================================================================

export async function getAutonomie(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    return sendJSON(res, 200, lireAutonomie());
  } catch (err) {
    return repondreErreur(res, err, "autonomie");
  }
}

export async function putAutonomie(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const body = await readJSON(req).catch(() => ({}));
    return sendJSON(res, 200, { ok: true, ...modifierAutonomie(body || {}) });
  } catch (err) {
    return repondreErreur(res, err, "autonomie");
  }
}
