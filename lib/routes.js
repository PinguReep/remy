// Table de routage unique de l'API, partagée entre le serveur local (server.js)
// et la fonction Vercel attrape-tout (api/[...slug].js). Une seule fonction
// serverless : le plan Vercel Hobby en limite le nombre à 12 par déploiement.

import * as h from "./handlers.js";
import * as hc from "./connaissances/handlers.js";
import * as ht from "./a-trancher.js";
import * as ha from "./arbre-routes.js";
import * as hp from "./planning-remy.js";
import { reparerRequete, sendJSON } from "./http.js";
import { controlerApp, infosVersion } from "./version.js";
import { estAutorise } from "./auth.js";
import { noterIncident } from "./incidents.js";
import { suivreRequete, getMajAuto, putMajAuto, cederMajAuto, getFond } from "./maj-auto-serveur.js";
import * as hpa from "./passerelle.js";

// La promesse du handler est ATTENDUE : avant, `return h.x(req, res), true`
// la laissait filer, et une erreur devenait un rejet non géré qui arrêtait
// le serveur (la tâche planifiée le relançait une minute plus tard, en
// laissant l'action à moitié faite et le client sans réponse).
const fini = async (promesse) => {
  await promesse;
  return true;
};

// Renvoie true si la requête a été prise en charge. Une erreur ne quitte
// jamais cette fonction : elle devient une réponse claire, et le serveur
// continue de tourner.
export async function routeApi(req, res) {
  // Une écriture en cours retient la mise à jour automatique de la tour, et
  // fait céder le travail de fond (lib/priorite.js).
  suivreRequete(req, res);
  try {
    return await aiguiller(req, res);
  } catch (err) {
    console.error(err);
    // Un code à transmettre (lib/incidents.js) ; le chemin sans sa requête
    // (« ?q=… » peut porter ce que Sam cherchait).
    const route = `${req.method} ${String(req.url || "").split("?")[0].slice(0, 120)}`;
    const code = noterIncident({ type: "route", route, erreur: err });
    if (!res.headersSent) {
      // Une base illisible n'est pas « une erreur serveur » de plus : Sam
      // doit savoir laquelle, et que rien n'a été écrasé.
      if (err.code === "BASE_ILLISIBLE") sendJSON(res, 503, { error: "base_illisible", message: err.message, code });
      else sendJSON(res, 500, { error: "Erreur serveur", code });
    } else if (!res.writableEnded) {
      res.end();
    }
    return true;
  }
}

async function aiguiller(req, res) {
  reparerRequete(req);
  const url = new URL(req.url, `http://${req.headers.host || "local"}`);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "api") return false;
  const m = req.method;

  // Version : toujours servie, même à une app trop ancienne (c'est ce qui lui
  // permet de dire « mets-moi à jour »).
  // Sans session : de quoi savoir si l'app est trop ancienne, rien de plus
  // (ni version exacte ni commit, comme /api/health).
  if (parts[1] === "version" && parts.length === 2 && m === "GET") {
    const v = infosVersion();
    return sendJSON(res, 200, estAutorise(req) ? v : { api: v.api, appMin: v.appMin }), true;
  }
  // Flux iCalendar (.ics) pour Calendrier iOS / Watch : authentifié par ?cle=…, sans X-Remy-App.
  if (parts[1] === "agenda.ics" && parts.length === 2 && m === "GET") return fini(h.getAgendaIcs(req, res));
  const tropAncienne = controlerApp(req);
  if (tropAncienne) return sendJSON(res, 426, tropAncienne), true;

  if (parts[1] === "login" && m === "POST") return fini(h.login(req, res));
  if (parts[1] === "logout" && m === "POST") return fini(h.logout(req, res));

  if (parts[1] === "memory" && parts.length === 2) {
    if (m === "GET") return fini(h.getMemory(req, res));
    if (m === "PUT") return fini(h.putMemory(req, res));
  }
  if (parts[1] === "costs" && m === "GET") return fini(h.getCosts(req, res));
  if (parts[1] === "appareils") {
    if (parts.length === 2 && m === "GET") return fini(h.getAppareils(req, res));
    if (parts.length === 2 && m === "POST") return fini(h.postAppareil(req, res));
    if (parts.length === 3 && m === "DELETE") return fini(h.deleteAppareil(req, res, parts[2]));
  }
  if (parts[1] === "modeles" && parts.length === 2) {
    if (m === "GET") return fini(h.getModeles(req, res));
    if (m === "PUT") return fini(h.putModeles(req, res));
  }
  if (parts[1] === "reglages" && parts.length === 2) {
    if (m === "GET") return fini(h.getReglagesHandler(req, res));
    if (m === "PUT") return fini(h.putReglagesHandler(req, res));
  }
  if (parts[1] === "briefing" && parts.length === 2 && m === "GET") return fini(h.getBriefing(req, res));
  if (parts[1] === "briefing" && parts[2] === "etat" && parts.length === 3 && m === "PUT") {
    return fini(h.setBriefingEtat(req, res));
  }
  if (parts[1] === "rituel" && parts.length === 2 && m === "GET") return fini(h.getRituel(req, res));
  if (parts[1] === "rituel" && parts[2] === "bilan" && parts.length === 3 && m === "POST") return fini(h.postBilanSoir(req, res));
  if (parts[1] === "today" && m === "GET") return fini(h.getToday(req, res));
  if (parts[1] === "dashboard" && parts.length === 2 && m === "GET") return fini(h.getDashboard(req, res));
  if (parts[1] === "semaine" && parts.length === 2 && m === "GET") return fini(h.getSemaine(req, res));
  // Le planning de Rémy à côté de celui de Motion (planning-remy-v1) : lecture seule, et les jugements de Sam.
  if (parts[1] === "planning-remy" && parts.length === 2 && m === "GET") return fini(hp.getPlanningRemy(req, res));
  if (parts[1] === "planning-remy" && parts[2] === "jugements" && parts.length === 3 && m === "POST") return fini(hp.postJugement(req, res));
  // Plan Studio & moteur cadence-moteur en worker_thread (plan-studio-v1, taches-remy-v1, plan-gestes-v1).
  if (parts[1] === "plan") {
    if (parts.length === 2 && m === "GET") return fini(h.getPlan(req, res));
    if (parts.length === 3 && parts[2] === "recalculer" && m === "POST") return fini(h.postRecalculerPlan(req, res));
    if (parts.length === 3 && parts[2] === "simuler" && m === "POST") return fini(h.postSimulerPlan(req, res));
    if (parts.length === 3 && parts[2] === "soulager" && m === "GET") return fini(h.getSoulagerPlan(req, res));
    if (parts.length === 4 && parts[2] === "soulager" && parts[3] === "appliquer" && m === "POST") {
      return fini(h.postAppliquerSoulager(req, res));
    }
  }
  if (parts[1] === "horaires" && parts.length === 2) {
    if (m === "GET") return fini(h.getHoraires(req, res));
    if (m === "PUT") return fini(h.putHoraires(req, res));
  }
  if (parts[1] === "bascule") {
    if (parts[2] === "motion" && parts.length === 3 && m === "GET") return fini(h.getBasculeMotion(req, res));
    if (parts[2] === "motion" && parts.length === 3 && m === "POST") return fini(h.postBasculeMotion(req, res));
    if (parts[2] === "motion" && parts[3] === "defaire" && parts.length === 4 && m === "POST") {
      return fini(h.postDefaireBasculeMotion(req, res));
    }
    if (parts[2] === "google" && parts.length === 3 && m === "GET") return fini(h.getBasculeGoogle(req, res));
    if (parts[2] === "google" && parts.length === 3 && m === "POST") return fini(h.postBasculeGoogle(req, res));
    if (parts[2] === "google" && parts[3] === "defaire" && parts.length === 4 && m === "POST") {
      return fini(h.postDefaireBasculeGoogle(req, res));
    }
  }
  if (parts[1] === "agenda" && parts[2] === "ics-cle" && parts.length === 3) {
    if (m === "GET") return fini(h.getCleIcs(req, res));
    if (m === "POST") return fini(h.postTournerCleIcs(req, res));
  }
  if (parts[1] === "focus") {
    if (parts.length === 2 && m === "GET") return fini(h.getFocusHandler(req, res));
    if (parts.length === 3 && parts[2] === "demarrer" && m === "POST") return fini(h.postDemarrerFocus(req, res));
    if (parts.length === 3 && parts[2] === "prolonger" && m === "POST") return fini(h.postProlongerFocus(req, res));
    if (parts.length === 3 && parts[2] === "terminer" && m === "POST") return fini(h.postTerminerFocus(req, res));
  }
  if (parts[1] === "incubateur") {
    if (parts.length === 2 && m === "GET") return fini(h.getIncubateur(req, res));
    if (parts.length === 2 && m === "POST") return fini(h.postIncubateur(req, res));
    if (parts.length === 4 && parts[3] === "promouvoir" && m === "POST") return fini(h.postPromouvoirIncubateur(req, res, parts[2]));
    if (parts.length === 3 && m === "DELETE") return fini(h.deleteIncubateur(req, res, parts[2]));
  }
  if (parts[1] === "autonomie" && parts.length === 2) {
    if (m === "GET") return fini(h.getAutonomie(req, res));
    if (m === "PUT") return fini(h.putAutonomie(req, res));
  }
  if (parts[1] === "reflection-focus" && parts.length === 2) {
    if (m === "GET") return fini(h.getReflectionFocusState(req, res));
    if (m === "PUT") return fini(h.putReflectionFocusState(req, res));
  }
  if (parts[1] === "projets" && parts.length === 2 && m === "GET") return fini(h.getProjets(req, res));
  if (parts[1] === "priorites" && parts.length === 2 && (m === "GET" || m === "PUT")) return fini(h.priorites(req, res));
  if (parts[1] === "priorites" && parts.length === 3 && parts[2] === "proposition" && m === "GET") return fini(h.propositionPriorites(req, res));
  if (parts[1] === "propositions" && parts[2] === "attente" && parts.length === 3 && m === "GET") return fini(h.propositionsEnAttente(req, res));
  if (parts[1] === "propositions" && parts[2] === "nuit" && parts.length === 3 && m === "POST") return fini(h.accepterSujetNuit(req, res));
  if (parts[1] === "mesures" && parts.length === 2 && m === "GET") return fini(h.getMesures(req, res));
  if (parts[1] === "lieux") {
    if (parts.length === 2 && m === "GET") return fini(h.getLieux(req, res));
    if (parts.length === 2 && m === "POST") return fini(h.changerLieu(req, res));
    if (parts.length === 3 && parts[2] === "evenements" && m === "POST") return fini(h.postEvenementsLieux(req, res));
    if (parts.length === 3 && (m === "PATCH" || m === "DELETE")) return fini(h.changerLieu(req, res, parts[2]));
  }
  if (parts[1] === "activite-pc") {
    if (parts.length === 2 && m === "GET") return fini(h.getActivitePC(req, res));
    if (parts.length === 2 && (m === "PUT" || m === "DELETE")) return fini(h.changerActivitePC(req, res));
    if (parts.length === 3 && parts[2] === "collecte" && m === "POST") return fini(h.collecterActivitePC(req, res));
  }
  if (parts[1] === "regles") {
    if (parts.length === 2 && m === "GET") return fini(h.getRegles(req, res));
    if (parts.length === 3 && parts[2] === "verifier" && m === "POST") return fini(h.verifierReglesHandler(req, res));
    if (parts.length === 3 && (m === "PATCH" || m === "DELETE")) return fini(h.changerRegle(req, res, parts[2]));
  }
  if (parts[1] === "incidents" && m === "GET") {
    if (parts.length === 2) return fini(h.getIncidents(req, res));
    if (parts.length === 3) return fini(h.getIncident(req, res, parts[2]));
  }
  if (parts[1] === "conseil" && parts.length === 2 && m === "GET") return fini(h.getConseil(req, res));
  if (parts[1] === "conseil" && parts[2] === "renouveler" && parts.length === 3 && m === "POST") return fini(h.postConseilRenouveler(req, res));
  if (parts[1] === "listes") {
    if (parts.length === 3 && parts[2] === "articles" && m === "POST") return fini(h.postArticlesListe(req, res));
    if (parts.length === 4 && parts[2] === "articles" && m === "PATCH") return fini(h.patchArticleListe(req, res, parts[3]));
    if (parts.length === 4 && parts[2] === "articles" && m === "DELETE") return fini(h.deleteArticleListe(req, res, parts[3]));
    if (parts.length === 2 && m === "GET") return fini(h.getListes(req, res));
    if (parts.length === 3 && m === "PUT") return fini(h.putListe(req, res, parts[2]));
    if (parts.length === 3 && m === "DELETE") return fini(h.deleteListe(req, res, parts[2]));
    if (parts.length === 4 && parts[3] === "elements" && m === "POST") return fini(h.postElements(req, res, parts[2]));
    if (parts.length === 4 && parts[3] === "retirer" && m === "POST") return fini(h.postRetirerElements(req, res, parts[2]));
    if (parts.length === 5 && parts[3] === "elements" && m === "PUT") return fini(h.putElement(req, res, parts[2], parts[4]));
    if (parts.length === 5 && parts[3] === "elements" && m === "DELETE") return fini(h.deleteElement(req, res, parts[2], parts[4]));
  }
  if (parts[1] === "rappels") {
    if (parts.length === 3 && parts[2] === "analyser" && m === "POST") return fini(h.postAnalyserRappels(req, res));
    if (parts.length === 2 && m === "GET") return fini(h.getRappels(req, res));
    if (parts.length === 2 && m === "POST") return fini(h.postRappels(req, res));
    if (parts.length === 3 && m === "PUT") return fini(h.putRappel(req, res, parts[2]));
    if (parts.length === 3 && m === "DELETE") return fini(h.deleteRappel(req, res, parts[2]));
  }
  if (parts[1] === "taches" && parts[3] === "etat" && parts.length === 4 && m === "PUT") {
    return fini(h.putEtatTache(req, res, parts[2]));
  }
  if (parts[1] === "taches" && parts[3] === "place" && parts.length === 4 && m === "PUT") {
    return fini(h.putPlaceTache(req, res, parts[2]));
  }
  if (parts[1] === "taches" && parts[3] === "passer-plus-tot" && parts.length === 4 && m === "GET") {
    return fini(h.getPasserPlusTot(req, res, parts[2]));
  }
  if (parts[1] === "dependances" && parts.length === 2 && m === "GET") return fini(h.getDependances(req, res));
  if (parts[1] === "taches" && parts[3] === "etiquettes" && parts.length === 4 && m === "PUT") {
    return fini(h.putCategoriesTache(req, res, parts[2]));
  }
  if (parts[1] === "etiquettes") {
    if (parts.length === 2 && m === "GET") return fini(h.getEtiquettes(req, res));
    if (parts.length === 3 && m === "PUT") return fini(h.putEtiquette(req, res, parts[2]));
    if (parts.length === 3 && m === "DELETE") return fini(h.deleteEtiquette(req, res, parts[2]));
  }
  if (parts[1] === "dossiers") {
    if (parts.length === 2 && m === "GET") return fini(h.getDossiers(req, res));
    if (parts.length === 3 && m === "PUT") return fini(h.putDossier(req, res, parts[2]));
    if (parts.length === 3 && m === "DELETE") return fini(h.deleteDossier(req, res, parts[2]));
    if (parts.length === 4 && parts[3] === "notes" && m === "POST") return fini(h.postNotes(req, res, parts[2]));
    if (parts.length === 5 && parts[3] === "notes" && m === "DELETE") return fini(h.deleteNote(req, res, parts[2], parts[4]));
  }
  if (parts[1] === "rattachements" && parts.length === 3 && m === "PUT") return fini(h.putRattachement(req, res, parts[2]));
  // L'arbre des projets (12/11, arbre-v1) et le verrou de « Ce que Rémy a compris » (verrou-v1).
  if (parts[1] === "noeuds") {
    if (parts.length === 2 && m === "GET") return fini(ha.getNoeuds(req, res));
    if (parts.length === 4 && parts[3] === "fiche" && m === "PUT") return fini(ha.putFiche(req, res, parts[2]));
    if (parts.length === 4 && parts[3] === "historique" && m === "GET") return fini(ha.getHistoriqueNoeud(req, res, parts[2]));
    if (parts.length === 4 && parts[3] === "resume-local" && m === "POST") return fini(ha.postResumeLocal(req, res, parts[2]));
  }
  if (parts[1] === "compris" && parts.length === 2 && m === "GET") return fini(ha.getCompris(req, res));
  if (parts[1] === "verrou" && parts.length === 2 && ["GET", "POST", "DELETE"].includes(m)) return fini(ha.verrou(req, res));
  if (parts[1] === "historique" && parts.length === 2 && m === "GET") return fini(h.getHistorique(req, res));
  // « À trancher » et la revue du dimanche (24/10) : lecture qui rassemble, reports.
  if (parts[1] === "a-trancher") {
    if (parts.length === 2 && m === "GET") return fini(ht.getATrancher(req, res));
    if (parts[2] === "reports" && parts.length === 3 && m === "POST") return fini(ht.postReport(req, res));
    if (parts[2] === "reports" && parts.length === 4 && m === "DELETE") return fini(ht.deleteReport(req, res, parts[3]));
    if (parts[2] === "rouvrir" && parts.length === 3 && m === "POST") return fini(ht.postRouvrir(req, res));
  }
  if (parts[1] === "revue") {
    if (parts.length === 2 && m === "GET") return fini(ht.getRevue(req, res));
    if (parts[2] === "decisions" && parts.length === 3 && m === "PUT") return fini(ht.putDecisions(req, res));
  }
  if (parts[1] === "capture" && parts[2] === "analyser" && parts.length === 3 && m === "POST") return fini(h.postAnalyserCapture(req, res));
  if (parts[1] === "capture" && parts[2] === "extraire" && parts.length === 3 && m === "POST") return fini(h.postExtraireCapture(req, res));
  if (parts[1] === "capture" && parts[2] === "image" && parts.length === 3 && m === "POST") return fini(h.capturerImage(req, res));
  if (parts[1] === "motion" && parts.length === 3) {
    if (parts[2] === "apply" && m === "POST") return fini(h.applyMotion(req, res));
    if (parts[2] === "undo" && m === "POST") return fini(h.undoMotion(req, res));
    if (parts[2] === "ledger" && m === "GET") return fini(h.getLedger(req, res));
    if (parts[2] === "file" && m === "GET") return fini(h.getFileMotion(req, res));
  }
  if (parts[1] === "reflection-suggest" && parts.length === 2) {
    if (m === "GET") return fini(h.getSuggestState(req, res));
    if (m === "POST") return fini(h.postSuggest(req, res));
  }
  if (parts[1] === "setup" && parts.length === 2) {
    if (m === "GET") return fini(h.getSetupState(req, res));
    if (m === "PUT") return fini(h.putSetupState(req, res));
  }
  if (parts[1] === "setup" && parts[2] === "analyse" && parts.length === 3 && m === "POST") {
    return fini(h.analyseOnboarding(req, res));
  }
  if (parts[1] === "setup" && parts[2] === "couverture" && parts.length === 4 && m === "DELETE") {
    return fini(h.viderCouvertureSection(req, res, parts[3]));
  }
  if (parts[1] === "google" && parts.length === 3) {
    // callback : c'est le navigateur qui revient de Google, en GET, sans session
    // d'app — l'authentification se fait par le `state` signé.
    if (parts[2] === "callback" && m === "GET") return fini(h.googleCallback(req, res));
    if (parts[2] === "status" && m === "GET") return fini(h.googleStatus(req, res));
    if (parts[2] === "auth" && m === "POST") return fini(h.googleAuth(req, res));
    if (parts[2] === "deconnexion" && m === "POST") return fini(h.googleDeconnexion(req, res));
    if (parts[2] === "apply" && m === "POST") return fini(h.applyAgenda(req, res));
    if (parts[2] === "undo" && m === "POST") return fini(h.undoAgenda(req, res));
    if (parts[2] === "test" && m === "POST") return fini(h.testerAgenda(req, res));
  }
  if (parts[1] === "pieces" && parts[2] === "essai" && parts.length === 3 && m === "POST") return fini(h.postEssaiPieces(req, res));
  if (parts[1] === "import" && parts.length === 2 && m === "POST") return fini(h.importerConversations(req, res));
  // Conversations externes (29/10) : Claude Code, T3 Code, ChatGPT, lus sur
  // la tour (docs/conversations-externes.md).
  if (parts[1] === "conversations-externes") {
    if (parts.length === 2 && m === "GET") return fini(hc.etat(req, res));
    if (parts[2] === "synchroniser" && parts.length === 3 && m === "POST") return fini(hc.synchroniser(req, res));
    if (parts[2] === "sources" && parts.length === 4 && m === "PUT") return fini(hc.reglerSource(req, res, parts[3]));
    if (parts[2] === "sources" && parts.length === 4 && m === "DELETE") return fini(hc.purger(req, res, parts[3]));
    if (parts[2] === "tout" && parts.length === 3 && m === "DELETE") return fini(hc.toutEffacer(req, res));
    if (parts[2] === "usage" && parts.length === 3 && m === "PUT") return fini(hc.reglerUsage(req, res));
    if (parts[2] === "liste" && parts.length === 3 && m === "GET") return fini(hc.liste(req, res));
    if (parts[2] === "jours" && parts.length === 3 && m === "GET") return fini(hc.jours(req, res));
    if (parts[2] === "chercher" && parts.length === 3 && m === "GET") return fini(hc.chercher(req, res));
    if (parts[2] === "nuit" && parts.length === 3 && m === "GET") return fini(hc.nuit(req, res));
    if (parts[2] === "conversations" && parts.length === 5 && m === "GET") return fini(hc.lire(req, res, parts[3], parts[4]));
    if (parts[2] === "chatgpt" && parts.length === 3 && m === "POST") return fini(hc.importerChatGPT(req, res));
    if (parts[2] === "chatgpt" && parts[3] === "telechargements" && parts.length === 4 && m === "POST") return fini(hc.repondreTelechargement(req, res));
  }
  // Les routes du lot B (19/10), gardées pour scripts/connaissances-etat.mjs.
  if (parts[1] === "connaissances") {
    if (parts.length === 2 && m === "GET") return fini(hc.etat(req, res));
    if (parts[2] === "sources" && parts.length === 3 && m === "PUT") return fini(hc.ancienReglage(req, res));
    if (parts[2] === "sources" && parts.length === 4 && m === "DELETE") return fini(hc.purger(req, res, parts[3]));
    if (parts[2] === "synchroniser" && parts.length === 3 && m === "POST") return fini(hc.synchroniser(req, res));
    if (parts[2] === "chercher" && parts.length === 3 && m === "GET") return fini(hc.chercher(req, res));
  }
  if (parts[1] === "capture" && parts.length === 2) {
    // POST : la seule route de l'app qui accepte AUSSI un jeton porteur (le
    // raccourci iPhone ne peut pas envoyer de cookie de session).
    if (m === "POST") return fini(h.capturer(req, res));
    if (m === "GET") return fini(h.listerCaptures(req, res));
  }
  if (parts[1] === "capture" && parts[2] === "jeton" && parts.length === 3) {
    if (m === "GET") return fini(h.etatJetonCapture(req, res));
    if (m === "POST") return fini(h.creerJetonCapture(req, res));
    if (m === "DELETE") return fini(h.supprimerJetonCapture(req, res));
  }
  if (parts[1] === "activite" && parts.length === 2 && m === "GET") return fini(h.getActivite(req, res));
  if (parts[1] === "activite" && parts[2] === "ping" && parts.length === 3 && m === "POST") {
    return fini(h.pingActivite(req, res));
  }
  if (parts[1] === "roadmap" && m === "GET") return fini(h.getRoadmap(req, res));
  if (parts[1] === "hash" && m === "POST") return fini(h.hashPassword(req, res));
  if (parts[1] === "health" && m === "GET") return fini(h.health(req, res));
  // Mise à jour automatique de la tour : état, occupation, pause (lib/maj-auto-serveur.js).
  if (parts[1] === "maj-auto" && parts.length === 2) {
    if (m === "GET") return fini(getMajAuto(req, res));
    if (m === "PUT") return fini(putMajAuto(req, res));
  }
  // Le fond cède la place à la mise à jour (12/11, lib/priorite.js).
  if (parts[1] === "maj-auto" && parts[2] === "ceder" && parts.length === 3 && (m === "POST" || m === "DELETE")) return fini(cederMajAuto(req, res));
  if (parts[1] === "fond" && parts.length === 2 && m === "GET") return fini(getFond(req, res));
  // La passerelle des outils de code (passerelle-v1) : réglages et clés, depuis le site.
  if (parts[1] === "passerelle" && parts.length === 2 && m === "GET") return fini(hpa.getPasserelleHandler(req, res));
  if (parts[1] === "passerelle" && parts.length === 2 && m === "PUT") return fini(hpa.putPasserelleHandler(req, res));
  if (parts[1] === "passerelle" && parts[2] === "cles" && parts.length === 4 && m === "POST") return fini(hpa.creerCleHandler(req, res, parts[3]));
  if (parts[1] === "passerelle" && parts[2] === "cles" && parts.length === 4 && m === "DELETE") return fini(hpa.revoquerCleHandler(req, res, parts[3]));
  if (parts[1] === "export" && parts.length === 2 && m === "GET") return fini(h.exporter(req, res));
  if (parts[1] === "dictee" && parts[2] === "correction" && parts.length === 3 && m === "POST") {
    return fini(h.postCorrectionDictee(req, res));
  }
  if (parts[1] === "transcribe" && parts.length === 2) {
    if (m === "GET") return fini(h.transcribeProbe(req, res));
    if (m === "POST") return fini(h.transcribeAudio(req, res));
  }
  if (parts[1] === "jobs" && parts[2] === "reflection" && (m === "GET" || m === "POST")) {
    return fini(h.reflectionJob(req, res));
  }

  if (parts[1] === "conversations") {
    if (parts.length === 2) {
      if (m === "GET") return fini(h.listConversations(req, res));
      if (m === "POST") return fini(h.createConversation(req, res));
    }
    if (parts.length === 3) {
      if (m === "GET") return fini(h.getConversation(req, res, parts[2]));
      if (m === "PATCH") return fini(h.renameConversation(req, res, parts[2]));
      if (m === "DELETE") return fini(h.deleteConversation(req, res, parts[2]));
    }
    if (parts.length === 4 && parts[3] === "messages" && m === "POST") {
      return fini(h.postMessage(req, res, parts[2]));
    }
    if (parts.length === 4 && parts[3] === "noeud" && m === "PUT") return fini(ha.putNoeudConversation(req, res, parts[2]));
    // Pièces jointes (12/11) : envoi, lecture de l'original, retrait avant l'envoi.
    if (parts.length === 4 && parts[3] === "pieces" && m === "POST") return fini(h.postPiece(req, res, parts[2]));
    if (parts.length === 5 && parts[3] === "pieces" && m === "GET") return fini(h.getPiece(req, res, parts[2], parts[4]));
    if (parts.length === 5 && parts[3] === "pieces" && m === "DELETE") return fini(h.deletePiece(req, res, parts[2], parts[4]));
    if (parts.length === 5 && parts[3] === "autorisations" && m === "POST") {
      return fini(h.repondreAutorisation(req, res, parts[2], parts[4]));
    }
    if (parts.length === 6 && parts[3] === "propositions" && parts[5] === "refus" && m === "POST") {
      return fini(h.refuserProposition(req, res, parts[2], parts[4]));
    }
    if (parts.length === 6 && parts[3] === "propositions" && parts[5] === "ajuster" && m === "POST") {
      return fini(h.ajusterProposition(req, res, parts[2], parts[4]));
    }
    if (parts.length === 6 && parts[3] === "propositions" && parts[5] === "regle" && m === "POST") {
      return fini(h.validerRegleProposee(req, res, parts[2], parts[4]));
    }
    if (parts.length === 6 && parts[3] === "propositions" && parts[5] === "carnet" && m === "POST") {
      return fini(h.validerCarnetPropose(req, res, parts[2], parts[4]));
    }
    if (parts.length === 4 && parts[3] === "stop" && m === "POST") {
      return fini(h.stopConversation(req, res, parts[2]));
    }
    if (parts.length === 4 && parts[3] === "compacter" && m === "POST") {
      return fini(h.compacterConversation(req, res, parts[2]));
    }
  }

  return false;
}
