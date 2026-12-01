// Handlers de routes, partagés entre le serveur local (server.js) et Vercel (api/).

import crypto from "node:crypto";
import { sendJSON, readJSON, readRawBody, getIP, sameOrigin, securityHeaders, diagnosticProxy } from "./http.js";
import { requireAuth, attemptLogin, clearSessionCookie, authConfigured, estAutorise, estDirectLocal } from "./auth.js";
import { exigerDeverrouillage, oublierSession } from "./verrou.js";
import { rattacherConversation, noeudDeConversation, noeudValide } from "./arbre.js";
import { jetonDe, appareilDuJeton, emettre as emettreJeton, lister as listerAppareils, revoquer as revoquerAppareil } from "./appareils.js";
import * as store from "./store.js";
import { lireEtat, resumeEtat } from "./sauvegarde.js";
import { CIRCUITS, etatCircuits, etatJobs, circuitActif } from "./jobs.js";
import { appliquer, annuler, refuser, ajuster, validerRegle, validerCarnet, listerJournal, lireJournal, etatsPropositions, joursPeremption, ErreurEcriture } from "./ecriture.js";
import { lirePriorites, historiquePriorites, enregistrerPriorites, contextePriorites, ErreurPriorites } from "./priorites.js";
import { infosVersion, dernierBuildVu } from "./version.js";
import { streamReply, cerveau, lireAccordWeb } from "./chat.js";
import { arreterGeneration, attendreFin, generationEnCours } from "./arret.js";
import { runReflection, suggestFocus } from "./reflection.js";
import { transcribeProvider, transcribe, transcriptionCloudBloquee, DICTEE_INDISPONIBLE, corrigerDictee } from "./transcribe.js";
import { providerName, verifierGlm, fournisseurDeFond, secoursCloudActif, reglagesCloud, webSansCarte, estSecoursCoupe, estPriveDeFond, nomModeleLocal } from "./providers.js";
import { rechercheLocaleActive, backendRecherche } from "./recherche.js";
import { modeRecherche } from "./recherche-rapide.js";
import { salleBlancheActive, recherchePriveeVerrouillee } from "./salle-blanche.js";
import { glmConfigured, libelleModele, machineGlm, modeleActif, modelesServis, modeleServiConnu, oublierChoixModele, oublierFenetre, sparksRepondent } from "./glm.js";
import { sonderSparks, resumeSparks } from "./sparks.js";
import { resumeCommerces } from "./commerces-maj.js";
import { coffre } from "./coffre.js";
import { applyActions, motionEnabled, verifierMotion, etatMotion, creerProjetMotion, fileMotion, etatFileMotion, quandTachesLues } from "./motion.js";
import * as sources from "./sources.js";
import { appliquerActions, creerProjetRemy } from "./taches.js";
import { appliquerAgendaRemy, lireJetonIcs } from "./agenda-remy.js";
import {
  focusActif,
  lireListesUnifiees,
  ecrireListeUnifiee,
  supprimerListeUnifiee,
  ecrireElementsListeUnifiee,
  modifierElementListeUnifiee,
  supprimerElementListeUnifiee,
  retirerElementsListeUnifiee,
  normaliserCurseursBilan,
  enregistrerBilanStructure,
  lireAutonomie,
} from "./productivite.js";
import { recalculer } from "./plan.js";
import { chrono, resume as resumeMesures } from "./mesures.js";
import { conseilPour, renouveler as renouvelerConseil } from "./conseil.js";
import { analyserCapture, analyserRappels, extraireInfos, ErreurAnalyse } from "./analyses.js";
import { page as pageHistorique } from "./historique.js";
import * as carnet from "./carnet.js";
import { journee, resumeCouts, resumeMemoire, debutJour, finJour, normTache } from "./dashboard.js";
import { proposerClassement } from "./proposition-priorites.js";
import { sessionsPubliques } from "./onboarding.js";
import { analyserCouverture } from "./couverture.js";
import { resume, horodate } from "./activite.js";
import { normaliserLot } from "./import.js";
import { itemsDe, avecEtats, ETATS, sujetsOuverts } from "./briefing.js";
import { briefingMatin, bilanSoir, menacees, faitsDepuis, texteBilan } from "./rituel.js";
import { db } from "./db.js";
import { verifierPropositionMotion } from "./arbitrage.js";
import { nettoyerCapture, promptCapture, lireDistillation, PROMPT_CAPTURE, SCHEMA_CAPTURE, texteChoisi, lireImage, texteImage, ORIGINES } from "./capture.js";
import { getProvider } from "./providers.js";
import { logCost } from "./chat.js";
import {
  googleConfigured,
  googleConnecte,
  redirectUri,
  urlConnexion,
  echangerCode,
  deconnecter,
  appliquerAgenda,
  lireEvenement,
  agendaJournee,
} from "./google.js";
import { PRENOM, dossierPrive } from "./profil.js";
import { lireIncident, derniersIncidents, codeValide, noterIncident } from "./incidents.js";
import { compacter } from "./compactage.js";
import * as pieces from "./pieces.js";
import { essayerLecture } from "./essai-pieces.js";
import { listerRegles, reglerRegle, supprimerRegle, verifierRegles } from "./regles.js";
import * as lieux from "./lieux.js";
import * as activitePC from "./activite-pc.js";
import { semaine as semaineDe, faitesDe } from "./semaine.js";
import { corrigerCoutsLocaux } from "./pricing.js";
import { ligneDuMatin } from "./connaissances/nuit.js";

// Diagnostic de configuration — aucune valeur secrète n'est renvoyée, uniquement
// présent/absent. Public exprès : utile pour vérifier le setup avant que le mot de
// passe soit configuré.
// « Présente » ne veut pas dire « valide ». Une clé révoquée ou périmée passait
// le diagnostic au vert pendant que TOUT Rémy était en panne — c'est arrivé le
// 18/08, et ça a coûté trois faux diagnostics. On la teste pour de bon, contre
// l'endpoint le moins cher de l'API (liste des modèles, gratuit), avec un cache
// court : /api/health est public, il ne doit pas devenir un levier d'abus.
let cacheCle = { at: 0, verdict: null };

async function verifierCleAnthropic() {
  const cle = process.env.ANTHROPIC_API_KEY;
  if (!cle && providerName() === "claude-code") return "— inutile : Claude passe par le CLI Claude Code (abonnement Max)";
  if (!cle) return "❌ absente";
  if (Date.now() - cacheCle.at < 60_000 && cacheCle.verdict) return cacheCle.verdict;
  let verdict;
  try {
    const r = await fetch("https://api.anthropic.com/v1/models?limit=1", {
      headers: { "x-api-key": cle, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(6000),
    });
    verdict = r.ok
      ? "✅ valide"
      : r.status === 401
        ? "❌ REFUSÉE par Anthropic (clé invalide ou révoquée) — Rémy ne peut pas répondre"
        : `⚠️ réponse ${r.status} d'Anthropic`;
  } catch (err) {
    // Une panne réseau n'est pas une clé morte : ne pas accuser à tort.
    verdict = `⚠️ vérification impossible (${err.name === "TimeoutError" ? "délai dépassé" : err.message})`;
  }
  cacheCle = { at: Date.now(), verdict };
  return verdict;
}

// « 29/10 à 05:10 », heure de la tour.
const quand = (iso) =>
  new Date(iso).toLocaleString("fr-FR", { timeZone: process.env.REMY_TZ || "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(" ", " à ");

export async function health(req, res) {
  // Sans session : « ok », rien d'autre — ni chemins disque, ni versions, ni
  // état des comptes branchés. Les détails : avec session, ou sur la tour.
  if (!estAutorise(req) && !estDirectLocal(req)) return sendJSON(res, 200, { ok: true });
  const onVercel = Boolean(process.env.VERCEL);
  const [cleAnthropic, motion, glm, sparks] = await Promise.all([
    verifierCleAnthropic(),
    verifierMotion(),
    verifierGlm({ maxAgeMs: 30_000 }),
    sonderSparks().catch(() => null),
  ]);
  return sendJSON(res, 200, {
    ok: true,
    stockage: store.redisConfig
      ? `✅ Redis connecté (via ${store.redisConfig.varName})`
      : onVercel
        ? "❌ Redis introuvable — les conversations seront PERDUES. Connecte la base Upstash au projet."
        : coffre()
          ? `✅ sur la tour — base ${store.dossierBase()}, coffre Obsidian ${coffre()}`
          : "fichier local (mode développement)",
    cle_api_anthropic: cleAnthropic,
    mot_de_passe: authConfigured() ? "✅ configuré" : "❌ pas encore configuré (APP_PASSWORD_HASH)",
    chiffrement_donnees: process.env.DATA_KEY
      ? "✅ activé"
      : coffre()
        ? "— lisible exprès (coffre Obsidian sur la tour, rien ne sort)"
        : "⚠️ désactivé (DATA_KEY absent)",
    session_secret: process.env.SESSION_SECRET ? "✅ présent" : "⚠️ absent (recommandé)",
    reflexion_nocturne: onVercel
      ? process.env.CRON_SECRET
        ? "✅ armée (cron 2h UTC)"
        : "⚠️ CRON_SECRET absent"
      : process.env.REMY_PLANIF === "off"
        ? "— coupée (REMY_PLANIF=off)"
        : `✅ planifiée sur la tour (${process.env.REMY_REFLEXION_HEURE ?? 4} h, heure de Paris)`,
    motion,
    agenda_google: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? "✅ configuré (connexion depuis l'onglet Onboarding)"
      : "— non configuré (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)",
    dictee_et_appel: (() => {
      const p = transcribeProvider();
      return p
        ? `✅ transcription via ${p.name} (${p.model})`
        : transcriptionCloudBloquee()
          ? "❌ Dictée Locale absente (DICTEE_LOCALE_URL) — et pas de cloud sans TRANSCRIPTION_CLOUD=on (D21)"
          : "❌ aucune clé (OPENAI_API_KEY, GROQ_API_KEY ou MISTRAL_API_KEY)";
    })(),
    moteur: providerName(),
    cerveau:
      cerveau() === "local"
        ? `local d'abord — ${await (async () => {
            // Le modèle vu sur /models, jamais un nom supposé (ancien réglage, défaut).
            await modeleActif();
            const id = modeleServiConnu();
            return id ? `${libelleModele(id)} sur les Sparks` : "modèle des Sparks inconnu (elles ne répondent pas)";
          })()} ; ${rechercheLocaleActive() ? `recherche web locale (${backendRecherche()})` : "Claude pour chercher sur le web"}${(await secoursCloudActif()) ? " ; Claude en secours (activé)" : " ; secours cloud COUPÉ (D21)"}`
        : "Claude (REMY_GLM_URL absent ou REMY_CERVEAU=cloud)",
    glm_local: glm.verdict,
    // Chaque Spark déclarée (REMY_SPARKS) : répond-elle, et quel modèle sert-elle.
    sparks: resumeSparks(sparks, libelleModele),
    version: (() => {
      const v = infosVersion();
      const app = dernierBuildVu();
      return `serveur ${v.serveur}${v.commit ? ` (${v.commit})` : ""} · API ${v.api}${app ? ` · app build ${app.build}` : ""}${v.appMin ? ` · build minimal ${v.appMin}` : ""}`;
    })(),
    sauvegardes: resumeEtat(lireEtat(store.dossierBase())),
    proxy: process.env.TRUST_PROXY
      ? "✅ TRUST_PROXY : l'adresse de chaque appareil vient de Tailscale Serve (dernière de X-Forwarded-For)"
      : diagnosticProxy.xffVu
        ? "⚠️ Tailscale Serve transmet l'adresse des appareils, mais TRUST_PROXY est absent : tous partagent les mêmes limites — pose TRUST_PROXY=1"
        : "— aucune adresse transmise par un proxy vue depuis le démarrage",
    travail_de_fond: await (async () => {
      try {
        const e = etatJobs();
        const coupes = Object.values(await etatCircuits()).filter((c) => !c.actif).map((c) => c.nom);
        // Daté : une alerte se lit avec son heure (et disparaît après un succès, ou 48 h).
        const pb = e.problemes.map((p) =>
          p.etat === "abandonne"
            ? `${p.type} abandonné le ${quand(p.a)} : ${p.erreur}`
            : `${p.type} en reprise (prochain essai le ${quand(p.reprise)}) : ${p.erreur}`,
        );
        const c = e.charge;
        return [
          pb.length ? `⚠️ ${pb.join(" · ")}` : "✅ aucun échec en attente",
          coupes.length ? `coupé par ${PRENOM} : ${coupes.join(", ")}` : null,
          // La garde de charge, pas les Sparks (voir la ligne « sparks ») : jusqu'au
          // 29/10 elle s'affichait « Sparks 0/2 », lu comme « aucune Spark ne répond ».
          `inférences en cours : ${c.taps + c.fond}${c.enAttente ? `, ${c.enAttente} en attente` : ""} (fond : ${c.max} à la fois au plus)${c.surcharge ? " — Sparks saturées, fond différé" : ""}`,
        ].filter(Boolean).join(" · ");
      } catch (err) {
        return `❌ file des jobs illisible : ${err.message}`;
      }
    })(),
    commerces: (() => {
      try {
        return resumeCommerces();
      } catch (err) {
        return `❌ base des commerces illisible : ${err.message}`;
      }
    })(),
    integrite_base: (() => {
      const ko = store.fichiersIllisibles();
      return ko.length
        ? `❌ illisible, rien n'y est écrit : ${ko.map((k) => `${k.fichier} (${k.raison})`).join(", ")} — restaure une sauvegarde`
        : "✅ aucun fichier illisible détecté";
    })(),
    memoire: await (async () => {
      try {
        const n = ((await store.getMemory()).text || "").length;
        if (n > store.MEMORY_MAX_CHARS) return `⚠️ ${n} caractères, au-delà de ${store.MEMORY_MAX_CHARS} : Rémy ne peut plus l'enrichir, raccourcis-la`;
        if (n < store.MEMORY_SEUIL_CONDENSATION) return `✅ ${n} / ${store.MEMORY_MAX_CHARS} caractères`;
        // Près du plafond : Rémy la condense au prochain échange (lib/chat.js), sauf circuit coupé.
        return (await circuitActif("memoire"))
          ? `✅ ${n} / ${store.MEMORY_MAX_CHARS} caractères — Rémy la condensera au prochain échange (l'ancienne version sera gardée)`
          : `⚠️ ${n} / ${store.MEMORY_MAX_CHARS} caractères, et la condensation est coupée dans les Réglages : raccourcis-la, ou rallume-la`;
      } catch (err) {
        return `❌ ${err.message}`;
      }
    })(),
  });
}

const MAX_MESSAGES_PER_MIN = 15; // limite d'envoi de messages par IP (protège la facture API)
const MAX_ANALYSES_PER_HOUR = 8; // analyse d'onboarding : l'appel le plus cher, relit tout l'historique
const MAX_PINGS_PER_MIN = 20; // signes de vie : 1/min attendu, la marge couvre plusieurs appareils
const MAX_IMPORTS_PER_HOUR = 60; // un gros export part en plusieurs paquets
const MAX_IMPORT_LOT = 40; // conversations par paquet
const MAX_IMPORT_OCTETS = 4_000_000; // un paquet d'import pèse plus qu'un message
const MAX_CAPTURES_PER_HOUR = 40; // une capture = un appel IA : le raccourci ne doit pas s'emballer

export async function login(req, res) {
  const body = await readJSON(req).catch(() => ({}));
  return attemptLogin(req, res, body.password, { appareil: typeof body.appareil === "string" ? body.appareil : null });
}

export async function logout(req, res) {
  // Se déconnecter reverrouille aussi « Ce que Rémy a compris ».
  try {
    if (sameOrigin(req) && estAutorise(req)) oublierSession({ headers: req.headers, appareil: jetonDe(req) ? appareilDuJeton(jetonDe(req)) : null });
  } catch {}
  // L'iPhone qui se déconnecte rend aussi son jeton.
  try {
    const a = appareilDuJeton(jetonDe(req));
    if (a && sameOrigin(req)) revoquerAppareil(a.id);
  } catch (err) {
    console.warn("Jeton non révoqué à la déconnexion :", err.message);
  }
  clearSessionCookie(req, res);
  return sendJSON(res, 200, { ok: true });
}

// --- Appareils (J0.8b) : la liste, un jeton pour l'app déjà connectée, la révocation.

export async function getAppareils(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    return sendJSON(res, 200, { appareils: listerAppareils().map((a) => ({ ...a, actuel: a.id === req.appareil?.id })) });
  } catch (err) {
    return sendJSON(res, 503, { error: "appareils", message: `Liste des appareils indisponible : ${err.message}` });
  }
}

// L'app installée avant le Lot 0 n'a qu'un cookie : elle demande ici son
// jeton, sans redemander le mot de passe. Réservé à une session par cookie —
// un jeton ne peut pas en fabriquer d'autres (un jeton volé puis révoqué ne
// laisse pas de descendance).
export async function postAppareil(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  if (req.appareil) return sendJSON(res, 403, { error: "appareil", message: "Un appareil ne peut pas en connecter un autre." });
  const body = await readJSON(req).catch(() => ({}));
  try {
    const a = emettreJeton(typeof body.nom === "string" ? body.nom : "iPhone");
    return sendJSON(res, 200, { ok: true, jeton: a.jeton, appareil: { id: a.id, nom: a.nom } });
  } catch (err) {
    return sendJSON(res, 503, { error: "appareils", message: `Jeton non émis : ${err.message}` });
  }
}

// Ce qu'un jeton d'appareil ne peut pas faire (l'app iPhone n'en a pas
// besoin) : créer un accès qui survivrait à sa révocation (jeton de capture,
// connexion Google), ou emporter toutes les données (export). Depuis le site.
function reserveAuSite(req, res) {
  if (!req.appareil) return false;
  sendJSON(res, 403, { error: "appareil", message: "Depuis le site seulement (avec le mot de passe), pas depuis un appareil connecté par jeton." });
  return true;
}

export async function deleteAppareil(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  if (!revoquerAppareil(decodeURIComponent(id))) return sendJSON(res, 404, { error: "introuvable", message: "Appareil introuvable ou déjà déconnecté" });
  return sendJSON(res, 200, { ok: true });
}

export async function listConversations(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, await store.listConversations());
}

export async function createConversation(req, res) {
  if (!requireAuth(req, res)) return;
  const body = await readJSON(req).catch(() => ({}));
  // Une conversation peut porter une session d'onboarding : Rémy reçoit alors
  // la consigne de clôture à CHAQUE message, sans que Sam la voie.
  const session = /^[a-z0-9-]{1,40}$/.test(String(body?.session || "")) ? body.session : null;
  // Une session n'a qu'UNE conversation. Si elle existe encore, on la rend
  // telle quelle au lieu d'en ouvrir une deuxième : c'est le serveur qui fait
  // foi, pas l'état du panneau (qui peut être périmé ou n'avoir jamais été
  // enregistré). Le client reconnaît une reprise à ses messages déjà présents.
  if (session) {
    const existante = await store.sessionConv(session);
    if (existante) return sendJSON(res, 200, existante);
  }
  const conv = {
    id: crypto.randomUUID(),
    title: "Nouvelle conversation",
    messages: [],
    ...(session ? { session, pinned: true } : {}),
    // Privée : jamais envoyée à Claude, même quand le modèle local est en panne.
    ...(body?.prive === true ? { prive: true } : {}),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await store.putConversation(conv);
  // Née de « En parler à Rémy » sur une branche de l'arbre (arbre-v1) : rattachée
  // à ce nœud. Un nœud illisible ne fait pas échouer la conversation.
  if (noeudValide(body?.noeud)) {
    try {
      rattacherConversation(conv.id, body.noeud, { origine: "en-parler" });
      conv.noeud = body.noeud;
    } catch (err) {
      console.warn("Conversation non rattachée à son nœud :", err.message);
    }
  }
  // Rattachement immédiat : la conversation d'une session ne peut plus être
  // orpheline, même si le panneau n'arrive jamais à enregistrer son état.
  if (session) {
    try {
      await store.attachSessionConv(session, conv.id);
    } catch (err) {
      console.warn("Session non rattachée :", err.message);
    }
  }
  return sendJSON(res, 201, conv);
}

export async function getConversation(req, res, id) {
  if (!requireAuth(req, res)) return;
  const conv = await store.getConversation(id);
  if (!conv) return sendJSON(res, 404, { error: "Conversation introuvable" });
  // L'état des propositions vient de la base (il fait foi), pas de la copie.
  // Les pièces jointes : leur fiche, pas le texte lu (l'original se rouvre).
  const vue = corrigerCoutsLocaux(etatsPropositions(conv, { jours: await joursPeremption() }));
  // Le nœud de l'arbre où elle est rattachée (arbre-v1) : clé absente sinon.
  const noeud = noeudDeConversation(id);
  const sortie = Array.isArray(vue?.messages) ? { ...vue, messages: pieces.messagesPublics(vue.messages) } : vue;
  return sendJSON(res, 200, noeud && sortie ? { ...sortie, noeud } : sortie);
}

export async function renameConversation(req, res, id) {
  if (!requireAuth(req, res)) return;
  const conv = await store.getConversation(id);
  if (!conv) return sendJSON(res, 404, { error: "Conversation introuvable" });
  const body = await readJSON(req).catch(() => ({}));

  // Épinglage : indépendant du renommage, les deux passent par ce PATCH.
  if (typeof body.pinned === "boolean") {
    conv.pinned = body.pinned;
  }

  // Rendre privée : à sens unique (comme les fils privés du fork). Ce qui a été
  // dit ici sous la promesse « ça reste chez moi » ne repart pas chez Claude
  // parce qu'un bouton a été décoché ; pour revenir au cloud, nouvelle conversation.
  if (body.prive === false && conv.prive) {
    return sendJSON(res, 400, { error: "Une conversation privée le reste — ouvre-en une nouvelle pour passer par Claude." });
  }
  if (body.prive === true) conv.prive = true;

  if (body.title !== undefined) {
    const title = String(body.title || "").trim();
    if (!title) return sendJSON(res, 400, { error: "Titre vide" });
    if (title.length > 80) return sendJSON(res, 400, { error: "Titre trop long (80 caractères max)" });
    conv.title = title;
    conv.renamed = true; // le premier message ne remplacera plus ce titre choisi
  } else if (typeof body.pinned !== "boolean" && body.prive !== true) {
    return sendJSON(res, 400, { error: "Rien à modifier" });
  }

  await store.putConversation(conv);
  return sendJSON(res, 200, {
    id: conv.id,
    title: conv.title,
    pinned: Boolean(conv.pinned),
    prive: Boolean(conv.prive),
    updatedAt: conv.updatedAt,
  });
}

export async function deleteConversation(req, res, id) {
  if (!requireAuth(req, res)) return;
  const ok = await store.deleteConversation(id);
  if (!ok) return sendJSON(res, 404, { error: "Conversation introuvable" });
  try {
    rattacherConversation(id, null);
  } catch {}
  // Ses pièces jointes partent avec elle (les originaux chiffrés).
  try {
    pieces.supprimerTout(id);
  } catch (err) {
    console.warn("Pièces jointes non effacées :", err.code || err.message);
  }
  return sendJSON(res, 200, { ok: true });
}

// --- Pièces jointes du chat (12/11, lib/pieces.js) -------------------------------

const MAX_PIECES_PER_HOUR = 120;

async function convPourPiece(req, res, id) {
  if (!requireAuth(req, res)) return null;
  if (!pieces.idConversationValide(id)) {
    sendJSON(res, 404, { error: "Conversation introuvable" });
    return null;
  }
  const conv = await store.getConversation(id);
  if (!conv) {
    sendJSON(res, 404, { error: "Conversation introuvable" });
    return null;
  }
  return conv;
}

// POST /api/conversations/:id/pieces { nom, donnees (base64), texte? } : la
// pièce est rangée (chiffrée) et sa fiche rendue ; elle rejoint le fil avec le
// message qui la cite (POST …/messages { pieces: [id] }).
export async function postPiece(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const count = await store.counterIncr(`remy:rl:piece:${getIP(req)}`, 3600);
  if (count > MAX_PIECES_PER_HOUR) return sendJSON(res, 429, { error: "pieces", message: "Trop de pièces jointes d'affilée : réessaie dans un moment." });
  const conv = await convPourPiece(req, res, id);
  if (!conv) return;
  if (conv.origine) return sendJSON(res, 409, { error: "pieces", message: "Conversation importée : on ne peut que la lire." });
  let corps;
  try {
    corps = await readJSON(req, pieces.CORPS_MAX);
  } catch (err) {
    if (/trop grand/i.test(err.message)) return sendJSON(res, 413, { error: "pieces", message: `Trop lourd : ${pieces.tailleLisible(pieces.PIECE_MAX)} au plus par pièce.` });
    return sendJSON(res, 400, { error: "pieces", message: "Envoi illisible : réessaie." });
  }
  let r;
  try {
    // Lue ici (texte, PDF, OCR, modèle de vision local) : la réponse attend la lecture.
    r = await pieces.recevoir(conv, corps, { journal: logCost });
  } catch (err) {
    const code = noterIncident({ type: "piece", conversation: id, erreur: err });
    return sendJSON(res, 500, { error: "pieces", message: "La tour n'a pas pu ranger la pièce (disque ou clé) : réessaie.", code });
  }
  if (r.statut) return sendJSON(res, r.statut, { error: "pieces", message: r.raison });
  return sendJSON(res, 201, pieces.vuePublique(pieces.pourMessage(r.piece)));
}

// GET /api/conversations/:id/pieces/:pid[?telecharger=1] : l'original, déchiffré.
export async function getPiece(req, res, id, pid) {
  const conv = await convPourPiece(req, res, id);
  if (!conv) return;
  let p;
  try {
    p = pieces.idPieceValide(pid) ? pieces.lire(id, pid) : null;
  } catch (err) {
    const code = noterIncident({ type: "piece", conversation: id, erreur: err });
    return sendJSON(res, 500, { error: "pieces", message: "Cette pièce est illisible sur la tour (clé des conversations changée ?).", code });
  }
  if (!p) return sendJSON(res, 404, { error: "pieces", message: "Pièce introuvable : elle a peut-être été effacée avec un message jamais parti." });
  const telecharger = new URL(req.url, "http://local").searchParams.get("telecharger") === "1";
  securityHeaders(res);
  res.statusCode = 200;
  for (const [k, v] of Object.entries(pieces.entetes(p.fiche, { telecharger }))) res.setHeader(k, v);
  res.setHeader("Content-Length", String(p.octets.length));
  res.end(p.octets);
}

// POST /api/pieces/essai : la tour essaie ce qu'elle sait lire (Réglages).
// Seulement sur ce geste ; une fois à la fois ; 0 $ (local), journalisé.
let essaiEnCours = null;
export async function postEssaiPieces(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const count = await store.counterIncr(`remy:rl:essai-pieces:${getIP(req)}`, 3600);
  if (count > 20) return sendJSON(res, 429, { error: "essai", message: "Trop d'essais d'affilée : réessaie dans un moment." });
  essaiEnCours ||= essayerLecture({ journal: logCost }).finally(() => (essaiEnCours = null));
  return sendJSON(res, 200, await essaiEnCours);
}

// DELETE /api/conversations/:id/pieces/:pid : retirée du composeur avant
// l'envoi. Une pièce déjà dans le fil part avec la conversation, pas seule.
export async function deletePiece(req, res, id, pid) {
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const conv = await convPourPiece(req, res, id);
  if (!conv) return;
  if (!pieces.idPieceValide(pid)) return sendJSON(res, 404, { error: "pieces", message: "Pièce introuvable." });
  if (pieces.estJointe(conv, pid)) return sendJSON(res, 409, { error: "pieces", message: "Cette pièce est déjà dans le fil : elle part avec la conversation." });
  pieces.supprimer(id, pid);
  return sendJSON(res, 200, { ok: true });
}

// La mémoire est derrière le verrou de « Ce que Rémy a compris » (verrou-v1) :
// un appareil connecté par jeton (l'app iPhone, qui ne sait pas encore
// déverrouiller) la lit encore sans ressaisie — limite dite dans le journal.
export async function getMemory(req, res) {
  if (!requireAuth(req, res)) return;
  if (!exigerDeverrouillage(req, res, { appareilExempte: true })) return;
  return sendJSON(res, 200, await store.getMemory());
}

export async function putMemory(req, res) {
  if (!requireAuth(req, res)) return;
  if (!exigerDeverrouillage(req, res, { appareilExempte: true })) return;
  const body = await readJSON(req).catch(() => ({}));
  if (typeof body.text !== "string") return sendJSON(res, 400, { error: "Champ text manquant" });
  if (body.text.length > store.MEMORY_MAX_CHARS) {
    return sendJSON(res, 400, { error: `Mémoire trop longue (max ${store.MEMORY_MAX_CHARS} caractères)` });
  }
  return sendJSON(res, 200, await store.putMemory(body.text));
}

// La roadmap affichée dans l'app — lecture seule. Elle vit avec les notes
// privées, sur la tour (REMY_PRIVE), jamais dans le dépôt public.
export async function getRoadmap(req, res) {
  if (!requireAuth(req, res)) return;
  const { readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  for (const file of [path.join(dossierPrive(), "constitution", "roadmap.md"), path.join(dossierPrive(), "roadmap.md")]) {
    try {
      return sendJSON(res, 200, { text: await readFile(file, "utf8") });
    } catch {}
  }
  return sendJSON(res, 200, { text: "_Pas de roadmap sur cette tour : pose-la dans `.remy\\prive\\constitution\\roadmap.md`._" });
}

export async function getBriefing(req, res) {
  if (!requireAuth(req, res)) return;
  const [current, history, etats] = await Promise.all([
    store.getBriefing(),
    store.listBriefings(),
    store.getBriefingEtats(),
  ]);
  return sendJSON(res, 200, {
    ...current,
    items: avecEtats(itemsDe(current.text), etats),
    history: history.map((b) => ({ ...b, items: avecEtats(itemsDe(b.text), etats) })),
  });
}

// Barrer un sujet (traité) ou l'écarter (pas pour moi). Un tap, pas de modèle.
export async function setBriefingEtat(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => ({}));
  const id = String(body?.id || "").toLowerCase();
  const etat = String(body?.etat || "");
  if (!/^[a-f0-9]{10}$/.test(id)) return sendJSON(res, 400, { error: "Sujet inconnu" });
  if (!ETATS.includes(etat)) return sendJSON(res, 400, { error: "État inconnu" });
  try {
    const etats = await store.setBriefingEtat(id, etat);
    return sendJSON(res, 200, { id, etat, etats });
  } catch (err) {
    console.error("État de sujet non enregistré :", err.message);
    return sendJSON(res, 500, { error: "Enregistrement impossible — réessaie." });
  }
}

// Écran 📅 Aujourd'hui : le briefing de la nuit + le planning, en un appel.
export async function getToday(req, res) {
  if (!requireAuth(req, res)) return;
  const [briefing, motion, etats] = await Promise.all([
    store.getBriefing(),
    sources.instantaneTaches().catch((err) => {
      console.warn("Planning indisponible :", err.message);
      return "";
    }),
    store.getBriefingEtats().catch(() => ({})),
  ]);
  return sendJSON(res, 200, {
    briefing: { ...briefing, items: avecEtats(itemsDe(briefing.text), etats) },
    motion,
  });
}

// Le tableau de bord, en UN aller-retour : la journée (Motion + Google), la nuit,
// l'activité, l'onboarding, la mémoire, les coûts. Chaque bloc échoue SEUL —
// Motion en panne ne doit pas vider l'écran, il doit dire « Motion indisponible »
// dans sa case pendant que le reste s'affiche.
// Une source lente ne retient pas l'écran : au-delà de 8 s, sa case dit
// « indisponible » et le reste s'affiche.
function lent(p, ms = 8000) {
  let t;
  return Promise.race([
    p,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error("délai dépassé")), ms); }),
  ]).finally(() => clearTimeout(t));
}

const val = (r, defaut = null) => (r.status === "fulfilled" ? r.value : defaut);
const etatSource = (r, actif) => {
  if (r.status === "rejected") {
    console.warn("Tableau de bord — source indisponible :", r.reason?.message);
    return "erreur";
  }
  return actif && r.value !== null ? "ok" : "off";
};

// La journée (Motion + agenda + états gardés par Remy), partagée par l'accueil
// et le conseil. Motion rend sa dernière liste tout de suite (relue derrière).
async function lireJourneeDuJour({ maintenant, frais = false }) {
  const finAgenda = chrono("google.jour");
  const [taches, evenements] = await Promise.allSettled([
    lent(sources.taches({ frais, maintenant })),
    lent(sources.agenda(debutJour(maintenant), finJour(maintenant)).finally(() => finAgenda())),
  ]);
  const annotees = annoterSur(val(taches) || [], maintenant);
  const j = avecEtatsSurs(journee({ taches: annotees, evenements: val(evenements) || [], maintenant }));
  return { j, taches: taches.status === "fulfilled" ? { status: "fulfilled", value: taches.value ? annotees : taches.value } : taches, evenements };
}

const rappelsSurs = () => {
  try {
    return carnet.lireRappels();
  } catch {
    return [];
  }
};

export async function getDashboard(req, res) {
  if (!requireAuth(req, res)) return;
  const maintenant = Date.now();
  const finTotal = chrono("dashboard");

  const [briefing, etats, jour, activite, setup, memoire, couts] = await Promise.allSettled([
    store.getBriefing(),
    store.getBriefingEtats(),
    // « frais=1 » : Sam a tiré pour rafraîchir — on relit pour de bon.
    lireJourneeDuJour({ maintenant, frais: new URL(req.url, "http://x").searchParams.get("frais") === "1" }),
    store.listActivite(14, maintenant),
    store.getSetup(),
    store.getMemory(),
    store.listCostEntries(),
  ]);
  const echec = { status: "rejected", reason: jour.reason };
  const { j: laJournee, taches, evenements } = jour.status === "fulfilled" ? jour.value : { j: {}, taches: echec, evenements: echec };
  // Le conseil réfléchi (GLM local) : le dernier gardé, recalculé derrière si
  // la journée a changé. Jamais attendu.
  const conseil = await conseilPour("maintenant", laJournee, { maintenant, rappels: rappelsSurs() }).catch(() => null);

  const b = val(briefing, {});
  const mem = val(memoire, { text: "", updatedAt: null });
  const statsProjets = sources.statsDispersionProjets(val(taches) || []);
  let sessionFocus = null;
  try {
    sessionFocus = focusActif({ maintenant });
  } catch {}
  const srcTaches = sources.sourceTachesActive();
  const srcAgenda = sources.sourceAgendaActive();
  return sendJSON(res, 200, {
    maintenant,
    briefing: b?.text || b?.generatedAt
      ? { text: b.text || "", generatedAt: b.generatedAt || null, items: avecEtats(itemsDe(b.text), val(etats, {})) }
      : null,
    journee: {
      ...laJournee,
      sources: { motion: etatSource(taches, sources.tachesActives()), agenda: etatSource(evenements, sources.agendaActif()) },
      motionLuA: sources.tachesLuesA() || null,
      // Fraîcheur des tâches, dite à l'app : quota, panne, liste ancienne…
      motion: sources.etatSourceTaches(),
    },
    activite: activite.status === "fulfilled" ? resume(activite.value, { jours: 14, aujourdhui: horodate(maintenant).jour }) : null,
    setup: setup.status === "fulfilled" ? { ...setup.value, sessions: sessionsPubliques() } : null,
    memoire: { ...resumeMemoire(mem.text), updatedAt: mem.updatedAt || null },
    couts: couts.status === "fulfilled" ? resumeCouts(couts.value, maintenant) : null,
    systeme: {
      motion: sources.tachesActives(),
      agenda: srcTaches === "remy" ? true : sources.agendaActif(),
      taches: srcTaches,
      agendaSource: srcAgenda,
      relireGoogle: sources.relireGoogleActif(),
      focusActif: sessionFocus,
      autonomie: (() => {
        try {
          return lireAutonomie().niveaux;
        } catch {
          return null;
        }
      })(),
      projetsActifsCount: statsProjets.projetsActifsCount,
      alerteDispersion: statsProjets.alerteDispersion,
      transcription: Boolean(transcribeProvider()),
      reflexion: Boolean(process.env.CRON_SECRET),
    },
    conseil,
    // Les échéances qui ne tiennent plus (rituel-v1) : le bandeau « menacée ».
    menacees: menacees({ taches: val(taches) || [], j: laJournee, maintenant }),
    serveurMs: Math.round(finTotal()),
  });
}

// --- Le rendez-vous quotidien (rituel-v1, 24/10) ------------------------------------
// Briefing du matin et bilan du soir, calculés ici sans IA (lib/rituel.js).
// L'iPhone les relit à chaque ouverture et en arrière-plan, et programme ses
// notifications locales avec : rien ne part ailleurs.

function faitsDuJour(depuis) {
  try {
    return faitsDepuis(db().prepare("SELECT ts, actions, results, annule FROM journal WHERE ts >= ? ORDER BY ts").all(depuis), depuis);
  } catch (err) {
    console.warn("Journal illisible pour le bilan :", err.message);
    return [];
  }
}

async function donneesRituel(maintenant) {
  const d0 = debutJour(maintenant);
  const demain = finJour(maintenant);
  const [taches, evenements, briefing, etats] = await Promise.allSettled([
    lent(sources.taches({ maintenant })),
    // Aujourd'hui et demain d'un coup : une lecture de l'agenda, pas deux.
    lent(sources.agenda(d0, finJour(demain + 3600_000))),
    store.getBriefing(),
    store.getBriefingEtats(),
  ]);
  const b = val(briefing, {}) || {};
  const sujets = sujetsOuverts(b.text, val(etats, {}), { maintenant, genereA: b.generatedAt || null });
  // Ce qui n'a pas répondu est dit dans le briefing, jamais pris pour une journée vide.
  const manque = [];
  if (taches.status === "rejected") manque.push(sources.sourceTachesActive() === "remy" ? "ton planning" : "Motion");
  if (evenements.status === "rejected") manque.push("ton agenda");
  return { taches, evenements, t: annoterSur(val(taches) || [], maintenant), e: val(evenements) || [], sujets, demain, manque };
}

export async function getRituel(req, res) {
  if (!requireAuth(req, res)) return;
  const maintenant = Date.now();
  const { taches, evenements, t, e, sujets, demain, manque } = await donneesRituel(maintenant);
  const j = avecEtatsSurs(journee({ taches: t, evenements: e, maintenant }));
  return sendJSON(res, 200, {
    maintenant,
    sources: { motion: etatSource(taches, sources.tachesActives()), agenda: etatSource(evenements, sources.agendaActif()) },
    aujourdhui: briefingMatin({ taches: t, evenements: e, pour: maintenant, maintenant, sujets, manque }),
    demain: briefingMatin({ taches: t, evenements: e, pour: demain + 12 * 3600_000, maintenant, sujets, manque }),
    soir: bilanSoir({ taches: t, evenements: e, faits: faitsDuJour(debutJour(maintenant)), maintenant, manque }),
    menacees: menacees({ taches: t, j, maintenant }),
    // Une ligne tirée la nuit de tes conversations d'hier (Claude Code, T3,
    // ChatGPT), lue ici, jamais écrite dans le briefing (29/10).
    conversations: ligneConversations(maintenant),
  });
}

function ligneConversations(maintenant) {
  try {
    return ligneDuMatin(maintenant);
  } catch (err) {
    console.warn("Conversations externes : ligne du matin illisible —", err.code || err.message);
    return null;
  }
}

// La ligne du soir (« comment ça s'est passé »), facultative, rangée avec les
// faits du jour pour la réflexion de nuit (elle lit les captures récentes).
export async function postBilanSoir(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => ({}));
  const { energie, motivation, avancement, curseursTexte } = normaliserCurseursBilan(body);
  const ressentiBrut = String(body?.ressenti || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const ressenti = [ressentiBrut, curseursTexte.length ? curseursTexte.join(" · ") : ""].filter(Boolean).join(" · ");
  const maintenant = Date.now();
  if (energie !== null || motivation !== null || avancement !== null || ressentiBrut) {
    try {
      enregistrerBilanStructure(
        { energie, motivation, avancement, ressenti: ressentiBrut },
        { maintenant },
      );
    } catch (err) {
      console.warn("Bilan structuré non enregistré :", err.message);
    }
  }
  const { t, e } = await donneesRituel(maintenant);
  const bilan = bilanSoir({ taches: t, evenements: e, faits: faitsDuJour(debutJour(maintenant)), maintenant });
  try {
    await store.addCapture({ source: "bilan", titre: "Bilan du soir", texte: texteBilan({ bilan, ressenti }) });
  } catch (err) {
    console.error("Bilan non rangé :", err.message);
    return sendJSON(res, 500, { error: "Bilan non rangé — réessaie." });
  }
  return sendJSON(res, 200, {
    ok: true,
    bilan: { energie, motivation, avancement, ressenti },
    phrase: "Bilan rangé : Rémy le relira cette nuit.",
  });
}

// Le conseil du moment, par type (maintenant, prochaine, libre, priorites).
export async function getConseil(req, res) {
  if (!requireAuth(req, res)) return;
  const maintenant = Date.now();
  const type = new URL(req.url, "http://x").searchParams.get("type") || "maintenant";
  const { j } = await lireJourneeDuJour({ maintenant });
  return sendJSON(res, 200, await conseilPour(type, j, { maintenant, rappels: rappelsSurs() }));
}

// « Un autre conseil » : recalcul par GLM, en demandant autre chose.
export async function postConseilRenouveler(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => ({}));
  const maintenant = Date.now();
  const { j } = await lireJourneeDuJour({ maintenant });
  return sendJSON(res, 202, await renouvelerConseil(String(body?.type || "maintenant"), j, { maintenant, rappels: rappelsSurs() }));
}

// Les temps mesurés côté tour (médiane, 95e centile) et l'état du quota Motion.
export async function getMesures(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, { mesures: resumeMesures(), motion: etatMotion() });
}

// La file du quota Motion (24/10) : l'app la lit pendant qu'une écriture
// attend, pour dire « en file : ~N s ». Aucune requête vers Motion.
export async function getFileMotion(req, res) {
  if (!requireAuth(req, res)) return;
  // Deux lecteurs : l'app (enFile, attenteMs, quotaParMinute) et la carte
  // « Appliquer » du site (quota, enAttente, attenteMs, pause429).
  return sendJSON(res, 200, motionEnabled() ? fileMotion() : { ...etatFileMotion(), enFile: 0, attenteMs: 0, quotaParMinute: null });
}

// Les incidents (codes d'erreur, 19/10) : jamais de contenu, seulement le
// contexte technique — Sam peut les copier et les transmettre tels quels.
export async function getIncidents(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, { incidents: derniersIncidents(30) });
}

export async function getIncident(req, res, code) {
  if (!requireAuth(req, res)) return;
  if (!codeValide(code)) return sendJSON(res, 400, { error: "Code attendu : R- suivi de 5 caractères (ex. R-7KQ2M)." });
  const e = lireIncident(code);
  if (!e) return sendJSON(res, 404, { error: "Incident inconnu sur cette tour (les 300 derniers sont gardés)." });
  // « Copier le diagnostic » : l'incident, et ce que chaque Spark sert MAINTENANT.
  return sendJSON(res, 200, { ...e, sparks: { a: new Date().toISOString(), liste: await sparksVues() } });
}

// --- Écriture Motion : uniquement sur clic explicite de Sam --------------------
// Le modèle ne peut PAS atteindre ces routes : elles exigent une session
// authentifiée et une origine de confiance. Il propose, Sam dispose.

// --- Écritures Motion et agenda : la chaîne d'écriture (lib/ecriture.js) -------------

function repondreEcriture(res, err, source) {
  if (err instanceof ErreurEcriture) return sendJSON(res, err.statut, { error: err.code, message: err.message });
  console.error(`Écriture ${source} échouée :`, err);
  return sendJSON(res, 502, { error: source, message: err.message });
}

// D'où vient l'écriture, pour le journal : le chat ou un geste direct, et
// l'appareil (« tap · iPhone de Sam ») quand il s'est identifié par jeton.
const origineDe = (req, demande) =>
  `${demande.convId ? "chat" : demande.depuisCapture ? "capture" : "tap"}${req.appareil ? ` · ${req.appareil.nom}` : ""}`;

// Le corps des anciennes routes : { actions, resume, convId, index } ; les
// nouveaux clients ajoutent propositionId et idCommande (clé d'idempotence
// d'un geste direct, rejouable sans double effet).
async function lireDemandeEcriture(req) {
  const body = await readJSON(req).catch(() => ({}));
  return {
    actions: Array.isArray(body.actions) ? body.actions : null,
    resume: String(body.resume || "").slice(0, 200),
    convId: typeof body.convId === "string" ? body.convId : null,
    index: Number.isInteger(body.index) ? body.index : null,
    propositionId: typeof body.propositionId === "string" ? body.propositionId : null,
    // Un geste né d'une capture analysée (l'historique le dit).
    depuisCapture: body.origine === "capture",
    idCommande: typeof body.idCommande === "string" ? body.idCommande : null,
    // Sam confirme une proposition périmée (ancienne ou date passée).
    confirmer: body.confirmer === true,
    // Une partie d'une proposition (propositions-partielles-v1) : les rangs gardés.
    rangs: Array.isArray(body.rangs) ? body.rangs.filter(Number.isInteger).slice(0, 100) : null,
  };
}

// « En attente » et « bloquée par » (dépendances, dans Remy) posés sur les
// tâches brutes de Motion, avant tout calcul. Base illisible : les tâches
// telles quelles (sans ces marques), jamais un écran vide.
function annoterSur(taches, maintenant = Date.now()) {
  try {
    return carnet.annoterTaches(taches, { maintenant });
  } catch (err) {
    console.warn("Dépendances des tâches illisibles :", err.message);
    return taches;
  }
}

// Chaque lecture complète de Motion : une bloquante finie ou supprimée
// ailleurs (dans Motion même) libère ce qu'elle retenait.
quandTachesLues((liste) => {
  if (sources.sourceTachesActive() !== "motion") return;
  const d = carnet.reconcilierBlocages(liste, { mode: "motion" });
  if (d.length) console.log(`Dépendances : ${d.length} tâche(s) débloquée(s) (bloquante finie ou supprimée dans Motion).`);
});

// « Bloquée » vient de la base : si elle est illisible, la journée s'affiche
// quand même, sans cette marque.
function avecEtatsSurs(j) {
  try {
    // La catégorie de chaque tâche (Voiture, Santé…), gardée dans Remy (18/10).
    return carnet.avecCategories(carnet.avecEtats(j));
  } catch (err) {
    console.warn("État des tâches illisible :", err.message);
    return j;
  }
}

// Demain et les 7 jours (24/10), sans IA : la liste des tâches, les horaires et
// UNE lecture de l'agenda pour toute la période.
export async function getSemaine(req, res) {
  if (!requireAuth(req, res)) return;
  const maintenant = Date.now();
  const n = Math.max(1, Math.min(14, Number(new URL(req.url, "http://x").searchParams.get("jours")) || 7));
  const finChrono = chrono("semaine");
  const d0 = debutJour(maintenant);
  let d1 = d0;
  for (let k = 0; k < n; k++) d1 = finJour(d1);
  const [taches, evenements, horaires] = await Promise.allSettled([
    lent(sources.taches({ maintenant })),
    lent(sources.agenda(d0, d1)),
    lent(sources.horaires()),
  ]);
  const s = semaineDe({ taches: annoterSur(val(taches) || [], maintenant), evenements: val(evenements) || [], horaires: val(horaires)?.plages || null, maintenant, jours: n });
  // Ce que Remy garde en plus de Motion : tâche en attente, catégories,
  // activité cochée. (« Commencée » ne concerne que la journée en cours.)
  try {
    const etats = carnet.etatsTaches();
    const cats = carnet.categoriesTaches();
    const poser = (t) => {
      if (!t) return t;
      if (t.type === "rdv") {
        const faitA = etats.get(`rdv:${t.id}`)?.faitA;
        return faitA ? { ...t, fait: true, faitA } : t;
      }
      const e = etats.get(t.id);
      return { ...t, ...(e?.bloquee && !t.bloquee ? { bloquee: true, raison: e.raison } : {}), ...(cats.has(t.id) ? { etiquettes: cats.get(t.id) } : {}) };
    };
    for (const j of s.jours) {
      j.items = j.items.map(poser);
      j.echeances = j.echeances.map(poser);
    }
  } catch (err) {
    console.warn("État des tâches illisible :", err.message);
  }
  // Le passé de la journée (heures-passe-v1) : ce qui a été coché par Rémy aujourd'hui, du journal de la tour.
  try {
    const entrees = db().prepare("SELECT ts, results, annulations FROM journal WHERE source = 'motion' AND ts >= ? AND ts < ? AND annule = 0 AND etat IN ('appliquee', 'appliquee_partiellement', 'annulation_partielle') ORDER BY ts").all(d0, d1);
    for (const j of s.jours) j.faites = faitesDe(entrees, j.debut, j.fin);
  } catch (err) {
    console.warn("Journal illisible (coches du jour) :", err.message);
  }
  return sendJSON(res, 200, {
    ...s,
    horaires: val(horaires)?.nom || null,
    sources: { motion: etatSource(taches, sources.tachesActives()), agenda: etatSource(evenements, sources.agendaActif()) },
    motion: sources.etatSourceTaches(),
    serveurMs: Math.round(finChrono()),
  });
}

// --- Carnet (Lot 1, J1.5) : listes, rappels, tâche bloquée ---------------------
// Écritures idempotentes (identifiants venus de l'iPhone) : l'app peut les
// rejouer après une coupure sans rien doubler.

async function carnetRepondre(req, res, faire) {
  if (!requireAuth(req, res)) return;
  if (req.method !== "GET" && !sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const corps = req.method === "PUT" || req.method === "POST" ? await readJSON(req).catch(() => ({})) : {};
    return sendJSON(res, 200, await faire(corps || {}));
  } catch (err) {
    if (err instanceof carnet.ErreurCarnet) return sendJSON(res, err.statut, { error: "carnet", message: err.message });
    throw err;
  }
}

export const getListes = (req, res) => carnetRepondre(req, res, () => lireListesUnifiees());
export const putListe = (req, res, id) => carnetRepondre(req, res, (c) => ecrireListeUnifiee(decodeURIComponent(id), c));
export const deleteListe = (req, res, id) => carnetRepondre(req, res, () => supprimerListeUnifiee(decodeURIComponent(id)));
export const postElements = (req, res, id) =>
  carnetRepondre(req, res, (c) => ecrireElementsListeUnifiee(decodeURIComponent(id), c));
export const putElement = (req, res, id, eid) =>
  carnetRepondre(req, res, (c) => modifierElementListeUnifiee(decodeURIComponent(id), decodeURIComponent(eid), c));
export const deleteElement = (req, res, id, eid) =>
  carnetRepondre(req, res, () => supprimerElementListeUnifiee(decodeURIComponent(id), decodeURIComponent(eid)));
// « Retirer les pris » : une requête pour tous les articles cochés (carnet-lot-v1).
export const postRetirerElements = (req, res, id) =>
  carnetRepondre(req, res, (c) => retirerElementsListeUnifiee(decodeURIComponent(id), c.ids));
export const getRappels = (req, res) => carnetRepondre(req, res, () => ({ rappels: carnet.lireRappels() }));
export const postRappels = (req, res) => carnetRepondre(req, res, (c) => carnet.ecrireRappels(c.rappels));
export const putRappel = (req, res, id) =>
  carnetRepondre(req, res, (c) => carnet.ecrireRappels([{ ...c, id: decodeURIComponent(id) }]));
export const deleteRappel = (req, res, id) => carnetRepondre(req, res, () => carnet.supprimerRappel(decodeURIComponent(id)));
// « bloqueePar » (taches-dependances-v1) : la liste des bloquantes, qui
// REMPLACE la précédente ([] : plus aucune). Clé absente : rien ne change
// (une app d'avant, qui n'envoie que bloquee/raison/commencee/fait).
// Un nœud (projets-bloques-v1, « dossier:<id> » ou « motion:<id> ») passe
// par la même route : `bloqueePar` (ce qu'il attend) et `fait` (« C'est
// fini » : ce qu'il retenait se débloque ; false le rouvre et le rétablit).
export const putEtatTache = (req, res, id) =>
  carnetRepondre(req, res, async (c) => {
    const i = decodeURIComponent(id);
    const a = (cle) => Object.prototype.hasOwnProperty.call(c, cle);
    const noeud = carnet.estNoeud(i);
    const avant = noeud && a("fait") ? carnet.etatsTaches().get(i) : null;
    const autres = ["bloquee", "commencee", "fait", "etat"].some(a);
    const r = autres || !a("bloqueePar") ? carnet.marquerTache(i, c) : { ok: true };
    if (noeud && a("fait")) {
      if (c.fait && !avant?.faitA) {
        const d = carnet.bloquanteTerminee(i, { noms: await nomsTout() });
        if (d.length) r.debloquees = d.map((x) => ({ id: x.id, nom: x.nom }));
      } else if (!c.fait && avant?.faitA) carnet.retablirBlocages(i, avant.faitA);
    }
    if (!a("bloqueePar")) {
      if (sources.sourceTachesActive() === "remy") await recalculer("état de tâche modifié").catch(() => {});
      return r;
    }
    const liste = sources.tachesConnues();
    const noms = await nomsTout(liste);
    // Une liste lue en entier dit ce qui est encore ouvert ; tronquée, elle ne prouve rien.
    const ouverts = liste && !liste.tronquee && liste.length ? new Set(liste.map((t) => String(t.id))) : null;
    const b = carnet.poserBlocages(i, c.bloqueePar, { noms, ouverts, origine: "tap", taches: liste });
    if (sources.sourceTachesActive() === "remy") await recalculer("dépendances modifiées").catch(() => {});
    return { ...r, bloqueePar: b.bloqueePar.map((x) => ({ id: x.id, nom: noms.get(x.id) || x.nom || null, ...(carnet.estNoeud(x.id) ? { noeud: true } : {}) })) };
  });

// Les noms connus : tâches (liste de la tour), projets (en cache) et dossiers de Remy.
async function nomsTout(liste = sources.tachesConnues()) {
  const noms = new Map((liste || []).map((t) => [String(t.id), t.name]));
  try {
    for (const d of carnet.lireDossiers()) noms.set(`dossier:${d.id}`, d.nom);
  } catch {}
  for (const t of liste || []) if (t?.project?.id && t.project.name) noms.set(`motion:${t.project.id}`, t.project.name);
  if (sources.tachesActives()) {
    const p = await Promise.race([sources.projets().catch(() => null), new Promise((r) => setTimeout(() => r(null), 3000).unref?.())]);
    for (const x of p?.projets || []) noms.set(`motion:${x.id}`, x.nom);
  }
  return noms;
}

// Les liens « bloquée par » et les tâches ouvertes parmi lesquelles choisir
export const getDependances = (req, res) =>
  carnetRepondre(req, res, async () => {
    const liste = sources.tachesActives() ? await sources.taches().catch(() => sources.tachesConnues()) : null;
    const noms = await nomsTout(liste);
    const { liens } = carnet.blocages();
    // Les projets et les dossiers, pour « Bloqué par… » (projets-bloques-v1).
    const noeuds = [];
    // `dans` : ce qui la contient (projets, dossiers parents) — l'app n'offre pas un choix qui bouclerait.
    let ctx = null;
    try {
      ctx = carnet.contexteNoeuds(liste);
    } catch {}
    const dans = (x) => {
      const c = ctx ? carnet.contenantsDe(ctx, x) : [];
      return c.length ? { dans: c } : {};
    };
    for (const [k, v] of noms) if (carnet.estNoeud(k)) noeuds.push({ id: k, titre: String(v || "(sans nom)").slice(0, 200), genre: k.startsWith("motion:") ? "projet" : "dossier", ...dans(k) });
    return {
      noeuds: noeuds.filter((n) => n.id !== "dossier:idees").slice(0, 400),
      liens: liens.map((l) => ({
        tache: { id: l.tache_id, nom: noms.get(l.tache_id) || l.tache_nom || null },
        bloquante: { id: l.bloquante_id, nom: noms.get(l.bloquante_id) || l.bloquante_nom || null },
        depuis: l.cree_a,
      })),
      taches: (liste || []).slice(0, 500).map((t) => ({
        id: String(t.id),
        titre: String(t.name || "(sans nom)").slice(0, 200),
        projet: t.project?.name ? String(t.project.name).slice(0, 80) : null,
        echeance: t.dueDate ? Date.parse(t.dueDate) || null : null,
        ...dans(String(t.id)),
      })),
      motion: sources.tachesActives() ? sources.etatSourceTaches() : { etat: "off" },
    };
  });
export const putCategoriesTache = (req, res, id) => carnetRepondre(req, res, (c) => carnet.categoriserTache(decodeURIComponent(id), c.etiquettes));

// Les tâches écrites avec une catégorie (proposition ajustée, rappel devenu
// tâche, capture rangée) la gardent : la tour la note sous l'identifiant que
// Motion vient de donner (création) ou que la tâche avait (modification).
function categoriserEcrites(actions, results) {
  (results || []).forEach((r, k) => {
    const ids = actions?.[k]?.etiquettes;
    if (!r?.ok || r.dejaLa || !["creer", "modifier"].includes(r.type) || !r.taskId || !Array.isArray(ids) || !ids.length) return;
    try {
      carnet.categoriserTache(r.taskId, ids);
    } catch (err) {
      console.warn("Catégorie de tâche non gardée :", err.message);
    }
  });
}

// Une proposition « d'abord A, puis B » (taches-dependances-v1) : chaque
// création porte `ref` (son nom court dans la proposition) et `bloquee_par`
// (des `ref` de la même proposition, ou des identifiants Motion). Les liens
// sont posés APRÈS l'écriture, avec les identifiants que Motion vient de
// donner ; un lien vers une création ratée ou écartée n'est pas posé, et le
// résultat le dit (`bloqueePar`, `liensRates`).
function lierEcrites(actions, results) {
  const parRef = new Map();
  (actions || []).forEach((a, k) => {
    const r = results?.[k];
    if (a?.type === "creer" && typeof a.ref === "string" && r?.ok && r.taskId) parRef.set(a.ref, { id: String(r.taskId), nom: r.nom || a.nom });
  });
  const refs = new Set((actions || []).filter((a) => a?.type === "creer" && typeof a.ref === "string").map((a) => a.ref));
  const connues = sources.tachesConnues() || [];
  const noms = new Map(connues.map((t) => [String(t.id), t.name]));
  for (const x of parRef.values()) noms.set(x.id, x.nom);
  (actions || []).forEach((a, k) => {
    const r = results?.[k];
    const propres = Array.isArray(a?.bloquee_par) ? a.bloquee_par : [];
    const dejaDansMotion = Array.isArray(a?.attend_ids) ? a.attend_ids : [];
    if (a?.type !== "creer" || (!propres.length && !dejaDansMotion.length) || !r?.ok || !r.taskId) return;
    const ids = dejaDansMotion.map(String);
    for (const [x, n] of Object.entries(a.noms_ids || {})) if (n && !noms.has(x)) noms.set(x, n);
    const rates = [];
    for (const b of propres) {
      if (parRef.has(b)) ids.push(parRef.get(b).id);
      // Créée sans succès, ou décochée avant validation : pas de lien vers rien.
      else rates.push({ ref: b, erreur: refs.has(b) ? "pas créée" : "écartée de la proposition" });
    }
    try {
      const { posees, refusees } = carnet.ajouterBlocages(String(r.taskId), ids, { noms, origine: "chat", taches: connues });
      if (posees.length) r.bloqueePar = posees.map((p) => ({ id: p.id, nom: p.nom || noms.get(p.id) || null }));
      const toutes = [...rates, ...refusees.map((x) => ({ id: x.id, nom: x.nom, erreur: x.erreur }))];
      if (toutes.length) r.liensRates = toutes;
    } catch (err) {
      console.warn("Dépendance non posée :", err.message);
      r.liensRates = [{ erreur: "base de la tour illisible" }];
    }
  });
}

// Une tâche terminée par Rémy : ce qu'elle retenait est libéré, et le
// résultat le dit (`debloquees` : l'app affiche « Y est débloquée »).
function debloquerTerminees(actions, results) {
  let noms = null;
  (results || []).forEach((r, k) => {
    const a = actions?.[k];
    if (a?.type !== "terminer" || !r?.ok || r.dejaLa) return;
    try {
      noms ||= new Map((sources.tachesConnues() || []).map((t) => [String(t.id), t.name]));
      const d = carnet.bloquanteTerminee(String(r.taskId || a.id), { nom: r.nom || a.nom, noms });
      if (d.length) r.debloquees = d.map((x) => ({ id: x.id, nom: x.nom }));
    } catch (err) {
      console.warn("Dépendances non levées :", err.message);
    }
  });
  // Un projet attendu dont c'était la dernière tâche ouverte (projets-bloques-v1) :
  // fini, ce qu'il retenait se débloque. Dit sur la coche qui l'a fini.
  try {
    const k = (results || []).findIndex((r, j) => actions?.[j]?.type === "terminer" && r?.ok && !r.dejaLa);
    if (k < 0) return;
    const avant = new Set(carnet.blocages().liens.filter((l) => carnet.estNoeud(l.bloquante_id)).map((l) => l.bloquante_id));
    const d = carnet.reconcilierNoeuds(sources.tachesConnues());
    if (!d.length) return;
    const apres = new Set(carnet.blocages().liens.filter((l) => carnet.estNoeud(l.bloquante_id)).map((l) => l.bloquante_id));
    results[k].debloquees = [...(results[k].debloquees || []), ...d.map((x) => ({ id: x.id, nom: x.nom }))];
    results[k].noeudsFinis = [...avant].filter((n) => !apres.has(n));
  } catch (err) {
    console.warn("Projets attendus non relus :", err.message);
  }
}

function attendreEcrites(actions, results) {
  const parRef = new Map();
  (actions || []).forEach((a, k) => {
    const r = results?.[k];
    if (a?.type === "creer" && typeof a.ref === "string" && r?.ok && r.taskId) parRef.set(a.ref, String(r.taskId));
  });
  let noms = null;
  (actions || []).forEach((a, k) => {
    if (a?.type !== "attendre") return;
    noms ||= new Map((sources.tachesConnues() || []).map((t) => [String(t.id), t.name]));
    const cible = a.cible && parRef.has(a.cible) ? parRef.get(a.cible) : a.cible;
    const ids = (Array.isArray(a.attend_ids) ? a.attend_ids : []).map(String);
    const rates = [];
    for (const b of Array.isArray(a.bloquee_par) ? a.bloquee_par : []) {
      if (parRef.has(b)) ids.push(parRef.get(b));
      else rates.push({ ref: b, erreur: "écartée de la proposition, ou pas créée" });
    }
    if (a.cible_nom) noms.set(cible, a.cible_nom);
    for (const [x, n] of Object.entries(a.noms_ids || {})) if (n) noms.set(x, n);
    try {
      if (!cible || (a.cible && !parRef.has(a.cible) && !carnet.estNoeud(a.cible))) throw new carnet.ErreurCarnet(400, "cible écartée de la proposition, ou pas créée");
      const { posees, refusees } = carnet.ajouterBlocages(cible, ids, { noms, origine: "chat", taches: sources.tachesConnues() });
      const toutes = [...rates, ...refusees.map((x) => ({ id: x.id, nom: x.nom, erreur: x.erreur }))];
      results[k] = {
        ok: posees.length > 0, type: "attendre", nom: a.nom || a.cible_nom || "—", cible,
        // Annulable depuis l'Historique : le lien posé ici est retiré (rien chez Motion).
        ...(posees.length ? { annulable: "lien" } : {}),
        bloqueePar: posees.map((p) => ({ id: p.id, nom: p.nom || noms.get(p.id) || null })),
        ...(toutes.length ? { liensRates: toutes } : {}),
        ...(posees.length ? {} : { erreur: toutes[0]?.erreur || "rien à attendre" }),
      };
    } catch (err) {
      results[k] = { ok: false, type: "attendre", nom: a.nom || a.cible_nom || "—", erreur: err instanceof carnet.ErreurCarnet ? err.message : "base de la tour illisible" };
    }
  });
}

// --- Étiquettes, dossiers (sous-projets), historique, analyses GLM (Lot 1) ---------

export const getEtiquettes = (req, res) => carnetRepondre(req, res, () => ({ etiquettes: carnet.lireEtiquettes() }));
export const putEtiquette = (req, res, id) => carnetRepondre(req, res, (c) => carnet.ecrireEtiquette(decodeURIComponent(id), c));
export const deleteEtiquette = (req, res, id) => carnetRepondre(req, res, () => carnet.supprimerEtiquette(decodeURIComponent(id)));
export const getDossiers = (req, res) => carnetRepondre(req, res, () => ({ dossiers: avecMarquesNoeuds(carnet.lireDossiers(), "dossier") }));

// « Bloqué par », « débloque », « fini » d'un nœud (projets-bloques-v1),
// posés sur les dossiers ou les projets Motion lus. Base illisible : tels quels.
function avecMarquesNoeuds(liste, genre) {
  try {
    const m = carnet.marquesNoeuds(sources.tachesConnues());
    if (!m.size) return liste;
    return (liste || []).map((x) => {
      const k = m.get(`${genre === "dossier" ? "dossier" : "motion"}:${x.id}`);
      return k ? { ...x, ...k } : x;
    });
  } catch (err) {
    console.warn("Projets bloqués illisibles :", err.message);
    return liste;
  }
}
export const deleteDossier = (req, res, id) => carnetRepondre(req, res, () => carnet.supprimerDossier(decodeURIComponent(id)));
export const postNotes = (req, res, id) => carnetRepondre(req, res, (c) => carnet.ecrireNotes(decodeURIComponent(id), c.notes));
export const deleteNote = (req, res, id, nid) => carnetRepondre(req, res, () => carnet.supprimerNote(decodeURIComponent(id), decodeURIComponent(nid)));
export const putRattachement = (req, res, tid) => carnetRepondre(req, res, (c) => carnet.rattacher(decodeURIComponent(tid), c.dossier || null));

// Un dossier ; « motion: true » crée aussi le projet dans Motion (ou nativement dans Rémy).
export const putDossier = (req, res, id) =>
  carnetRepondre(req, res, async (c) => {
    const i = decodeURIComponent(id);
    let projetMotion = null;
    if (c.motion === true && !carnet.projetMotionDu(i)) {
      if (sources.sourceTachesActive() === "remy") {
        projetMotion = creerProjetRemy(c.nom).id;
      } else {
        try {
          projetMotion = (await creerProjetMotion(c.nom)).id;
        } catch (err) {
          throw new carnet.ErreurCarnet(502, `Motion n'a pas créé le projet : ${err.message}`);
        }
      }
    }
    return { ...carnet.ecrireDossier(i, c, { projetMotion }), projetMotion: projetMotion || carnet.projetMotionDu(i) };
  });

export async function getHistorique(req, res) {
  if (!requireAuth(req, res)) return;
  const q = new URL(req.url, "http://x").searchParams;
  const limite = Number(q.get("limite")) || 80;
  try {
    // Paginé et filtrable (historique-v2) : « suite » se renvoie dans « avant ».
    return sendJSON(res, 200, pageHistorique({ limite, avant: q.get("avant"), filtre: q.get("filtre") }));
  } catch (err) {
    return sendJSON(res, 500, { error: "historique", message: `Historique illisible (base de la tour) : ${err.message}` });
  }
}

async function analyseRepondre(req, res, faire) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const corps = await readJSON(req).catch(() => ({}));
    return sendJSON(res, 200, await faire(corps || {}));
  } catch (err) {
    if (err instanceof ErreurAnalyse) return sendJSON(res, err.statut, { error: "analyse", message: err.message });
    throw err;
  }
}

export const postAnalyserCapture = (req, res) =>
  analyseRepondre(req, res, async (c) => {
    const { j } = await lireJourneeDuJour({ maintenant: Date.now() }).catch(() => ({ j: null }));
    const projets = sources.tachesActives() ? await sources.projets().catch(() => null) : null;
    const dossiers = [...(projets?.projets || []).map((p) => ({ nom: p.nom })), ...carnet.lireDossiers().map((d) => ({ nom: d.nom }))];
    void j;
    return analyserCapture(c.texte, { etiquettes: carnet.lireEtiquettes(), listes: lireListesUnifiees().listes, dossiers });
  });

export const postAnalyserRappels = (req, res) =>
  analyseRepondre(req, res, () => analyserRappels(carnet.lireRappels(), carnet.lireEtiquettes()));

// Onglet Projets de l'app : les projets (Motion ou Rémy), en lecture seule.
export async function getProjets(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sources.tachesActives()) return sendJSON(res, 200, { projets: [], sansProjet: 0, motion: false });
  try {
    const p = await sources.projets({ annoter: (t) => annoterSur(t) });
    return sendJSON(res, 200, { ...p, ...(p?.projets ? { projets: avecMarquesNoeuds(p.projets, "motion") } : {}), motion: true });
  } catch (err) {
    console.warn("Projets illisibles :", err.message);
    return sendJSON(res, 502, { error: "motion", message: "Motion ne répond pas : tes projets n'ont pas pu être lus." });
  }
}

export async function applyMotion(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const demande = await lireDemandeEcriture(req);
  if (!sources.tachesEcritureActive()) return sendJSON(res, 400, { error: "Motion n'est pas connecté" });
  const enModeRemy = sources.sourceTachesActive() === "remy";
  try {
    const r = await appliquer({
      source: "motion",
      origine: origineDe(req, demande),
      ...demande,
      valider: (actions) => {
        const aVerifier = (actions || []).filter((a) => a?.type !== "place");
        const { bloquants } = verifierPropositionMotion(aVerifier);
        if (!bloquants.length) return null;
        console.warn("Proposition Motion refusée (confusion tâche/rendez-vous) :", bloquants[0].message);
        return bloquants[0].message + " Redemande à Rémy de le passer dans l'agenda.";
      },
      executer: async (actions) => {
        // « attendre » (projets-bloques-v1) n'écrit rien chez Motion : à part,
        // puis remis à sa place dans les résultats.
        const pourTaches = actions.filter((a) => a?.type !== "attendre");
        const deSource = pourTaches.length
          ? enModeRemy
            ? appliquerActions(pourTaches)
            : await applyActions(pourTaches)
          : [];
        let m = 0;
        const results = actions.map((a) => (a?.type === "attendre" ? null : deSource[m++] ?? { ok: false, type: a?.type, nom: a?.nom, erreur: "pas de réponse" }));
        attendreEcrites(actions, results);
        categoriserEcrites(actions, results);
        lierEcrites(actions, results);
        debloquerTerminees(actions, results);
        if (enModeRemy && results.some((x) => x?.ok && !x.dejaLa)) {
          await recalculer(demande.resume || "modification des tâches").catch(() => {});
        }
        return results;
      },
    });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreEcriture(res, err, "motion");
  }
}

export async function undoMotion(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => ({}));
  try {
    const r = await annuler({ source: "motion", journalId: body.id });
    retablirApresAnnulation(body.id, r);
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreEcriture(res, err, "motion");
  }
}

// Une coche annulée : la tâche est rouverte dans Motion, ce qu'elle retenait
// redevient bloqué (les liens levés par cette coche reviennent).
function retablirApresAnnulation(journalId, r) {
  try {
    const e = lireJournal(journalId);
    if (!e) return;
    const rates = new Set((r?.undone || []).filter((u) => u && u.ok === false).map((u) => u.index));
    (e.actions || []).forEach((a, k) => {
      const res = e.results?.[k];
      // « attendre » annulé : le lien posé par la proposition est retiré.
      if (a?.type === "attendre" && res?.ok && res.cible) {
        const garder = (carnet.blocages().par.get(res.cible) || []).map((x) => x.id).filter((x) => !(res.bloqueePar || []).some((p) => p.id === x));
        carnet.poserBlocages(res.cible, garder);
        return;
      }
      if (a?.type !== "terminer" || !res?.ok || rates.has(k) || !(res.taskId || a.id)) return;
      carnet.retablirBlocages(String(res.taskId || a.id), e.ts);
      for (const n of res.noeudsFinis || []) carnet.retablirBlocages(n, e.ts);
    });
  } catch (err) {
    console.warn("Dépendances non rétablies après l'annulation :", err.message);
  }
}

export async function getLedger(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, { entries: listerJournal(200) });
}

// « Non merci » : enregistré, la proposition ne revient pas au rechargement.
// Sam ajuste une proposition avant de dire oui (date, durée, catégorie…), ou
// en range une partie en rappels (créés par l'iPhone). Rien n'est appliqué ici.
export async function ajusterProposition(req, res, convId, propositionId) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => ({}));
  try {
    return sendJSON(res, 200, await ajuster({ convId, propositionId: decodeURIComponent(propositionId), actions: body?.actions, convertis: body?.convertis }));
  } catch (err) {
    return repondreEcriture(res, err, "proposition");
  }
}

export async function refuserProposition(req, res, convId, propositionId) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    return sendJSON(res, 200, await refuser({ convId, propositionId: decodeURIComponent(propositionId) }));
  } catch (err) {
    return repondreEcriture(res, err, "proposition");
  }
}

// Focus de la réflexion nocturne : la consigne one-shot que Sam peut donner
// avant la nuit (« occupe-toi de X »). Consommée par runReflection.
export async function getReflectionFocusState(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, await store.getReflectionFocus());
}

export async function putReflectionFocusState(req, res) {
  if (!requireAuth(req, res)) return;
  const body = await readJSON(req).catch(() => ({}));
  if (typeof body.text !== "string") return sendJSON(res, 400, { error: "Champ text manquant" });
  if (body.text.length > 1000) return sendJSON(res, 400, { error: "Consigne trop longue (1000 caractères max)" });
  return sendJSON(res, 200, await store.putReflectionFocus(body.text));
}

// Pré-réflexion : Rémy propose les sujets de la nuit (max 3, ancrés sur des
// signaux réels). GET = suggestions conservées ; POST = en générer de nouvelles.
export async function getSuggestState(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, await store.getReflectionSuggestions());
}

export async function postSuggest(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    return sendJSON(res, 200, await suggestFocus());
  } catch (err) {
    console.error("Pré-réflexion échouée :", err);
    return sendJSON(res, 502, {
      error: "suggest",
      message: estSecoursCoupe(err) ? err.message : "Pré-réflexion impossible pour le moment — réessaie.",
    });
  }
}

// Panneau ⚙️ Configuration : quelles sessions guidées sont faites.
export async function getSetupState(req, res) {
  if (!requireAuth(req, res)) return;
  // Les sessions viennent du serveur : c'est lui qui analyse la couverture, le
  // client ne doit pas avoir sa propre copie de la liste (elles divergeraient).
  // `cerveau` : le site dit « 0 € » quand l'analyse tourne sur les Sparks.
  return sendJSON(res, 200, { ...(await store.getSetup()), sessions: sessionsPubliques(), cerveau: cerveau() });
}

// « Combien de questions il reste » : Rémy relit ce que Sam lui a déjà dit et
// coche les repères. Toujours déclenché par Sam (un appel IA ne part jamais
// tout seul), et journalisé dans le panneau coûts.
// Auto-test de l'agenda : créer un événement, le relire, le supprimer. Trois
// appels réels, une trace lisible. C'est la seule façon de savoir si la chaîne
// entière marche — les identifiants sont bons, le jeton est valide, le scope
// autorise l'écriture — sans attendre le premier vrai rendez-vous.
export async function testerAgenda(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const count = await store.counterIncr(`remy:rl:gtest:${getIP(req)}`, 3600);
  if (count > 10) return sendJSON(res, 429, { error: "Trop de tests d'affilée." });

  const etapes = [];
  const note = (quoi, ok, detail) => etapes.push({ quoi, ok, detail: String(detail || "").slice(0, 200) });
  // Loin devant, à une heure improbable : même si la suppression échouait, ça
  // ne polluerait pas une vraie journée de Sam.
  const debut = new Date(Date.now() + 30 * 86_400_000);
  debut.setUTCHours(3, 0, 0, 0);
  // Titre unique : si un test précédent avait échoué à supprimer son événement,
  // le garde-fou anti-doublon bloquerait tous les suivants.
  const titre = `Rémy — test de connexion ${crypto.randomBytes(2).toString("hex")} (à ignorer)`;
  let id = null;
  try {
    const [cree] = await appliquerAgenda([
      { type: "creer", titre, debut: debut.toISOString(), duree: "15", description: "Créé puis supprimé automatiquement par Rémy." },
    ]);
    if (!cree?.ok) throw new Error(cree?.erreur || "création refusée");
    id = cree.eventId;
    note("Création", true, `« ${titre} » le ${debut.toLocaleDateString("fr-FR")}`);
  } catch (err) {
    note("Création", false, err.message);
    return sendJSON(res, 200, { ok: false, etapes });
  }

  try {
    // Par identifiant, pas via l'instantané : celui-ci ne couvre que 7 jours, et
    // l'événement de test est volontairement placé loin devant.
    const ev = await lireEvenement(id);
    const bon = ev?.summary === titre;
    note("Relecture", bon, bon ? "l'événement est bien dans l'agenda de Google" : `retrouvé sous un autre nom : « ${ev?.summary} »`);
  } catch (err) {
    note("Relecture", false, err.message);
  }

  try {
    const [sup] = await appliquerAgenda([{ type: "supprimer", id, titre }]);
    if (!sup?.ok) throw new Error(sup?.erreur || "suppression refusée");
    note("Suppression", true, "l'agenda est revenu à son état d'origine");
  } catch (err) {
    // Le pire cas : on a créé sans pouvoir supprimer. Il faut le dire, avec de
    // quoi retrouver l'événement à la main.
    note("Suppression", false, `${err.message} — supprime-le à la main : « ${titre} », le ${debut.toLocaleDateString("fr-FR")}`);
  }
  return sendJSON(res, 200, { ok: etapes.every((e) => e.ok), etapes });
}

// --- Capture : « donne ça à Rémy », en un geste ----------------------------------
//
// Aucune API ne permet de lire les conversations ChatGPT ou Claude. Le seul
// chemin temps réel est que Sam pousse la matière — depuis la feuille de
// partage de son iPhone (raccourci + jeton) ou en la collant dans l'app.
//
// Rémy absorbe en silence : pas de conversation ouverte, pas de question posée.

const MODELE_CAPTURE = process.env.REMY_CAPTURE_MODEL || "claude-sonnet-5";

export async function capturer(req, res) {
  const fin = chrono("capture");
  try {
    return await capturerBrut(req, res);
  } finally {
    fin();
  }
}

async function capturerBrut(req, res) {
  // Deux entrées : la session de l'app (Sam colle un texte) ou le jeton du
  // raccourci iPhone (aucun cookie ne peut voyager depuis la feuille de partage).
  const porteur = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const parJeton = porteur ? await store.jetonCaptureValide(porteur) : false;
  if (!parJeton) {
    if (!requireAuth(req, res)) return;
    if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  }

  const count = await store.counterIncr(`remy:rl:cap:${getIP(req)}`, 3600);
  if (count > MAX_CAPTURES_PER_HOUR) {
    return sendJSON(res, 429, { error: "Trop de captures d'affilée — réessaie dans un moment." });
  }

  const body = await readJSON(req, 200_000).catch(() => null);
  if (!body) return sendJSON(res, 413, { error: "Texte trop volumineux" });
  // La file d'envoi de l'iPhone (capture-idempotente-v1, 25/10) : une capture
  // notée sans réseau part au retour de la tour, avec son identifiant ; une
  // coupure pendant l'envoi la fait renvoyer. La tour rend alors la réponse
  // déjà donnée, sans la retenir ni appeler le modèle une seconde fois.
  const cle = cleCapture(body.idCapture);
  if (cle) {
    const deja = captureDejaRecue(cle);
    if (deja) return sendJSON(res, deja.statut, { ...deja.corps, rejoue: true });
    if (capturesEnCours.has(cle)) {
      const r = await capturesEnCours.get(cle);
      return sendJSON(res, r.statut, { ...r.corps, rejoue: true });
    }
  }
  // « Retenir seulement ça » : les infos cochées par Sam, pas le texte entier.
  const choisis = Array.isArray(body.choisis) ? texteChoisi(body.choisis, body.source) : null;
  if (Array.isArray(body.choisis) && !choisis) return sendJSON(res, 400, { error: "Aucune info cochée" });
  const { capture, raison } = nettoyerCapture(choisis ?? body.texte, {
    source: body.source,
    titre: choisis ? body.titre || `Choisi par ${PRENOM}` : body.titre,
    choisi: Boolean(choisis),
    // Un texte « partage » ne vient que de la feuille de partage de l'iPhone.
    depuis: ORIGINES.includes(body.depuis) ? body.depuis : body.source === "partage" ? "iphone" : null,
  });
  if (!capture) return sendJSON(res, 400, { error: raison });

  // « differe » (Siri, extensions, 24/10) : ils n'ont que quelques secondes.
  // La tour répond dès la capture reçue, puis l'absorbe de son côté ; le texte
  // est gardé quoi qu'il arrive (voir absorberCapture).
  if (body.differe === true) {
    if (cle) noterCaptureRecue(cle, { statut: 202, corps: { ok: true, differe: true } });
    sendJSON(res, 202, { ok: true, differe: true });
    absorberCapture(capture).catch((err) => console.error("Capture différée échouée :", err.message));
    return;
  }
  // Posée AVANT tout `await` : un renvoi arrivé pendant l'absorption attend
  // la même réponse au lieu d'en lancer une seconde.
  const travail = absorberCapture(capture);
  if (cle) capturesEnCours.set(cle, travail);
  let reponse;
  try {
    reponse = await travail;
  } finally {
    if (cle) capturesEnCours.delete(cle);
  }
  // Seul ce qui a été gardé est rejoué tel quel ; un échec (502) se retente.
  if (cle && reponse.statut < 300) noterCaptureRecue(cle, reponse);
  return sendJSON(res, reponse.statut, reponse.corps);
}

// Les captures reçues de la file de l'iPhone, par identifiant : la table des
// commandes (clés d'idempotence), source « capture ». Un identifiant de
// l'iPhone (UUID) ; autre chose est ignoré, la capture part comme avant.
const capturesEnCours = new Map();
const cleCapture = (id) => (typeof id === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(id) ? `capture:${id}` : null);

function captureDejaRecue(cle) {
  try {
    const r = db().prepare("SELECT resultat FROM commandes WHERE id = ? AND source = 'capture'").get(cle);
    return r?.resultat ? JSON.parse(r.resultat) : null;
  } catch (err) {
    // Base illisible : la capture part comme avant (au pire, retenue deux fois).
    console.warn("Capture : trace d'envoi illisible —", err.message);
    return null;
  }
}

function noterCaptureRecue(cle, reponse) {
  try {
    const t = Date.now();
    db().prepare(`
      INSERT INTO commandes (id, source, origine, proposition_id, etat, journal_id, resultat, cree_a, maj_a)
      VALUES (?, 'capture', 'capture', NULL, 'appliquee', NULL, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET resultat = excluded.resultat, maj_a = excluded.maj_a`).run(cle, JSON.stringify(reponse), t, t);
  } catch (err) {
    console.warn("Capture gardée, mais sa trace d'envoi non :", err.message);
  }
}

// Distille une capture dans la mémoire de Rémy. Rend la réponse à faire
// ({ statut, corps }) ; le texte est gardé dans tous les cas (la nuit le relira).
// `prive` : modèle local ou rien (une image partagée peut montrer n'importe
// quoi de la vie de Sam).
async function absorberCapture(capture, { prive = false } = {}) {
  try {
    const provider = fournisseurDeFond();
    const memoire = await store.getMemory();
    const reqId = crypto.randomUUID();
    const { text, usage, model, stopReason } = await provider.complete({
      prive,
      system: PROMPT_CAPTURE,
      prompt: promptCapture(memoire.text, capture),
      model: MODELE_CAPTURE,
      // Même précaution que partout : de la place pour la réflexion ET la
      // réponse, un effort borné, et un schéma pour que la forme soit sûre.
      maxTokens: 12_000,
      effort: "low",
      schema: SCHEMA_CAPTURE,
    });
    await logCost("capture", provider.name, model, usage, reqId, capture.titre || "Capture");

    let brut = null;
    try {
      const t = (text || "").trim();
      const d = t.indexOf("{");
      const f = t.lastIndexOf("}");
      if (d !== -1 && f > d) brut = JSON.parse(t.slice(d, f + 1));
    } catch {}
    const distille = lireDistillation(brut, memoire.text);
    if (!distille) {
      console.warn(
        "Capture non distillée (%d caractères, stop=%s) — mémoire inchangée, capture conservée.",
        (text || "").length, stopReason || "?",
      );
      // La capture est gardée quand même : la réflexion nocturne la relira, et
      // Sam n'aura pas à repousser le même texte.
      await store.addCapture({ ...capture, ajouts: [] });
      return { statut: 200, corps: { ok: true, ajouts: [], memoire: false } };
    }

    try {
      await store.putMemory(distille.memoire);
    } catch (err) {
      if (err.code !== "MEMOIRE_TROP_LONGUE") throw err;
      // Mémoire pleine : la capture est gardée (la nuit la relira), la mémoire
      // reste telle quelle, et Sam le sait.
      console.warn("Capture : mémoire NON réécrite —", err.message);
      await store.addCapture({ ...capture, ajouts: [] });
      return { statut: 200, corps: { ok: true, ajouts: [], memoire: false, message: "Mémoire pleine : capture gardée, mémoire inchangée." } };
    }
    await store.addCapture({ ...capture, ajouts: distille.ajouts });
    return { statut: 200, corps: { ok: true, ajouts: distille.ajouts, memoire: true } };
  } catch (err) {
    console.error("Capture échouée :", err.message);
    // Le texte n'est jamais perdu : gardé tel quel, la réflexion de la nuit le
    // relira. Et Sam sait pourquoi il n'a pas été absorbé tout de suite.
    const panne = err?.nature === "occupe" ? "est occupé" : err?.nature === "delai" ? "n'a pas fini à temps" : "ne répond pas";
    const pourquoi = estSecoursCoupe(err)
      ? `${nomModeleLocal()} ${panne} et le secours Claude est coupé`
      : estPriveDeFond(err)
        ? `${nomModeleLocal()} ${panne}`
        : "le modèle n'a pas répondu";
    const garde = await store.addCapture({ ...capture, ajouts: [] }).then(() => true, () => false);
    if (garde) {
      return { statut: 200, corps: { ok: true, ajouts: [], memoire: false, message: `Pas absorbé tout de suite (${pourquoi}) : Rémy le relira cette nuit.` } };
    }
    return { statut: 502, corps: { error: "capture", message: `Rémy n'a pas pu garder ce texte (${pourquoi}) — réessaie.` } };
  }
}

// Une image partagée depuis l'iPhone (24/10) : rangée dans le coffre, et le
// texte que l'iPhone y a lu (avec le mot de Sam) distillé comme une capture,
// par le modèle local seulement. Sans texte, l'image est seulement rangée :
// aucun appel au modèle.
const MAX_IMAGE_CORPS = 4_200_000; // une image de 3 Mo en base64, plus son texte

export async function capturerImage(req, res) {
  const fin = chrono("capture");
  try {
    if (!requireAuth(req, res)) return;
    if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
    const count = await store.counterIncr(`remy:rl:cap:${getIP(req)}`, 3600);
    if (count > MAX_CAPTURES_PER_HOUR) {
      return sendJSON(res, 429, { error: "capture", message: "Trop de captures d'affilée — réessaie dans un moment." });
    }
    const body = await readJSON(req, MAX_IMAGE_CORPS).catch(() => null);
    if (!body) return sendJSON(res, 413, { error: "capture", message: "Image trop lourde pour la tour (3 Mo au plus) : réduis-la avant de l'envoyer." });
    const image = lireImage(body.image);
    if (!image.octets) return sendJSON(res, image.statut, { error: "capture", message: image.raison });

    const at = Date.now();
    let chemin;
    try {
      chemin = store.garderImageCapture(image.octets, image.ext, at);
    } catch (err) {
      console.error("Image partagée non rangée :", err.message);
      return sendJSON(res, 500, { error: "capture", message: "La tour n'a pas pu ranger l'image (disque) — réessaie." });
    }
    const titre = String(body.titre || "").trim().slice(0, 120) || "Image partagée";
    const extra = chemin ? { image: chemin } : {};
    // D'où vient l'image : l'iPhone ou l'ordinateur (le site) ; inconnu, rien n'est deviné.
    const depuis = ORIGINES.includes(body.depuis) ? body.depuis : null;
    const texte = texteImage({ texte: body.texte, mot: body.mot, titre: body.titre, lien: body.lien, joint: body.joint, depuis });
    const { capture } = nettoyerCapture(texte, { source: "partage", titre, at, depuis });
    if (!capture) {
      // Rien à apprendre (une photo sans texte ni mot) : rangée, c'est tout.
      await store.addCapture({ texte: "", source: "partage", titre, at, ajouts: [], image: chemin, ...(depuis ? { depuis } : {}) });
      return sendJSON(res, 200, {
        ok: true, ajouts: [], memoire: false, ...extra,
        message: !chemin
          ? "Image reçue, mais cette tour ne garde pas les images."
          : coffre() ? "Image rangée dans ton coffre (Captures/Images)." : "Image rangée sur ta tour.",
      });
    }
    const { statut, corps } = await absorberCapture({ ...capture, image: chemin, prive: true }, { prive: true });
    return sendJSON(res, statut, statut === 200 ? { ...corps, ...extra } : corps);
  } finally {
    fin();
  }
}

// Avant « Retenir » : Rémy propose les infos qu'il garderait d'un long texte,
// Sam coche (rien n'est écrit ici). GLM local seulement (lib/analyses.js).
export async function postExtraireCapture(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const count = await store.counterIncr(`remy:rl:capx:${getIP(req)}`, 3600);
  if (count > MAX_CAPTURES_PER_HOUR) return sendJSON(res, 429, { error: "Trop de demandes d'affilée — réessaie dans un moment." });
  const body = await readJSON(req, 200_000).catch(() => null);
  if (!body) return sendJSON(res, 413, { error: "Texte trop volumineux" });
  try {
    const memoire = await store.getMemory();
    return sendJSON(res, 200, await extraireInfos(body.texte, { source: body.source, memoire: memoire.text }));
  } catch (err) {
    if (err instanceof ErreurAnalyse) return sendJSON(res, err.statut, { error: "analyse", message: err.message });
    throw err;
  }
}

// Le jeton du raccourci iPhone. Il n'est montré qu'à sa création : ensuite, on
// ne sait plus que sa date et sa dernière utilisation.
export async function etatJetonCapture(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, { jeton: await store.jetonCaptureExiste() });
}

export async function creerJetonCapture(req, res) {
  if (!requireAuth(req, res)) return;
  if (reserveAuSite(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const jeton = await store.nouveauJetonCapture();
  return sendJSON(res, 200, { jeton, avertissement: "Ce jeton ne sera plus jamais affiché." });
}

export async function supprimerJetonCapture(req, res) {
  if (!requireAuth(req, res)) return;
  if (reserveAuSite(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  await store.revoquerJetonCapture();
  return sendJSON(res, 200, { ok: true });
}

export async function listerCaptures(req, res) {
  if (!requireAuth(req, res)) return;
  const captures = await store.listCaptures(20);
  // L'extrait complet n'a rien à faire dans une liste : on rend de quoi
  // reconnaître la capture, pas de quoi la relire.
  return sendJSON(res, 200, captures.map((c) => ({
    at: c.at, source: c.source, titre: c.titre,
    apercu: (c.extrait || "").slice(0, 160),
    ajouts: c.ajouts || [],
  })));
}

// --- Import des conversations d'ailleurs (ChatGPT, Claude) -----------------------

// Le navigateur envoie les conversations BRUTES qu'il a cochées, par paquets
// (le corps d'une requête est plafonné). Toute la lecture de format se fait ici,
// où elle est testée.
export async function importerConversations(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const count = await store.counterIncr(`remy:rl:imp:${getIP(req)}`, 3600);
  if (count > MAX_IMPORTS_PER_HOUR) {
    return sendJSON(res, 429, { error: "Trop d'imports d'affilée — réessaie dans un moment." });
  }

  let body;
  try {
    body = await readJSON(req, MAX_IMPORT_OCTETS);
  } catch {
    return sendJSON(res, 413, {
      error: "Paquet trop gros — réduis le nombre de conversations cochées d'un coup.",
    });
  }
  const brutes = Array.isArray(body?.conversations) ? body.conversations : null;
  if (!brutes) return sendJSON(res, 400, { error: "Aucune conversation reçue" });
  if (brutes.length > MAX_IMPORT_LOT) return sendJSON(res, 400, { error: "Trop de conversations d'un coup" });

  try {
    // Deux imports du même export ne doivent pas créer de doublons.
    const dejaVues = new Set(
      (await store.listConversations()).map((c) => c.origine?.cle).filter(Boolean),
    );
    const { ok, ignorees } = normaliserLot(brutes, { dejaVues });
    const importees = [];
    for (const c of ok) {
      const conv = {
        id: crypto.randomUUID(),
        title: c.titre,
        messages: c.messages,
        createdAt: c.creeA || Date.now(),
        // Fraîche dans Rémy, datée d'origine à l'affichage : elle remonte en tête
        // de la liste (Sam vient de l'ajouter) sans mentir sur son âge.
        updatedAt: Date.now(),
        renamed: true,
        // Privée d'office : ce qui a été dit ailleurs ne part jamais chez Claude.
        prive: true,
        origine: { ...c.origine, importeA: Date.now(), tronquee: c.tronquee },
      };
      await store.putConversation(conv);
      importees.push({ id: conv.id, titre: conv.title, messages: conv.messages.length });
    }
    return sendJSON(res, 200, { importees, ignorees });
  } catch (err) {
    console.error("Import de conversations échoué :", err.message);
    return sendJSON(res, 500, { error: "Import impossible pour le moment — réessaie." });
  }
}

// --- Activité : présence et messages, jour par jour ------------------------------

// Signe de vie du navigateur. Zéro appel IA, zéro contenu : un créneau de
// 5 minutes. Le rate limit protège d'un onglet qui s'emballerait.
export async function pingActivite(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const count = await store.counterIncr(`remy:rl:act:${getIP(req)}`, 60);
  if (count > MAX_PINGS_PER_MIN) return sendJSON(res, 429, { error: "Trop de signaux" });
  try {
    const rec = await store.pingActivite();
    return sendJSON(res, 200, { jour: rec.jour, creneaux: rec.creneaux.length, messages: rec.messages });
  } catch (err) {
    // Une mesure qui tombe ne doit pas remonter comme une panne à l'écran.
    console.warn("Ping d'activité échoué :", err.message);
    return sendJSON(res, 200, { jour: horodate().jour, creneaux: 0, messages: 0, degrade: true });
  }
}

export async function getActivite(req, res) {
  if (!requireAuth(req, res)) return;
  const url = new URL(req.url, `http://${req.headers.host || "local"}`);
  const demande = parseInt(url.searchParams.get("jours") || "14", 10);
  const jours = Math.min(Math.max(Number.isFinite(demande) ? demande : 14, 1), 90);
  try {
    const cartes = await store.listActivite(jours);
    return sendJSON(res, 200, resume(cartes, { jours, aujourdhui: horodate().jour }));
  } catch (err) {
    console.error("Lecture de l'activité échouée :", err.message);
    return sendJSON(res, 500, { error: "Activité illisible pour le moment." });
  }
}

export async function analyseOnboarding(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  // C'est l'appel IA le plus cher de l'app (il relit tout l'historique) : le
  // bouton se désactive côté écran, mais la facture ne doit pas dépendre de ça.
  const count = await store.counterIncr(`remy:rl:onb:${getIP(req)}`, 3600);
  if (count > MAX_ANALYSES_PER_HOUR) {
    return sendJSON(res, 429, {
      error: "Trop d'analyses en peu de temps — réessaie dans un moment.",
    });
  }
  const t0 = Date.now();
  try {
    const { couverture, vide } = await analyserCouverture();
    return sendJSON(res, 200, { couverture, vide, analyseA: Date.now() });
  } catch (err) {
    // Le message du fournisseur peut contenir du JSON brut : Sam n'a pas à le
    // lire dans un bandeau. Il part dans les logs, pas à l'écran.
    console.warn("Analyse d'onboarding échouée :", err.message);
    // Chaque cause a sa phrase : « réessaie » sur un refus enverrait Sam
    // retaper indéfiniment un bouton qui ne peut pas marcher.
    const propre =
      estSecoursCoupe(err)
        ? err.message
        : err.message === "REFUS"
          ? "Rémy a préféré ne pas rendre cette analyse. Tes pourcentages avancent quand même au fil des sessions."
          : err.message === "TROP_LONG"
            ? "L'analyse a été coupée avant la fin — réessaie."
            : /illisible/i.test(err.message || "")
              ? "Rémy a mal rendu son analyse — réessaie."
              : "Analyse impossible pour le moment — réessaie.";
    // Le détail technique part AUSSI à l'écran, derrière un repli : sans accès
    // aux logs Vercel, c'est le seul moyen de diagnostiquer sans deviner.
    return sendJSON(res, 502, {
      error: propre,
      detail: `${err.detail || err.message || "?"} — ${Math.round((Date.now() - t0) / 1000)} s`,
    });
  }
}

// « Marquer à refaire » sur une section : la jauge repart de zéro. Seul geste
// qui RETIRE de la couverture, et il vient de Sam.
export async function viderCouvertureSection(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const couverture = await store.viderCouverture(id);
  if (couverture === null) return sendJSON(res, 400, { error: "Section inconnue" });
  return sendJSON(res, 200, { couverture });
}

// --- Google Calendar : connexion, agenda, écriture validée ----------------------

// L'état de connexion, pour l'écran. Aucun jeton n'en sort jamais.
export async function googleStatus(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, {
    configure: googleConfigured(),
    connecte: await googleConnecte(),
    retour: redirectUri(req),
  });
}

// Départ du consentement Google. Le `state` est signé côté serveur et rejoué au
// retour : sans lui, n'importe qui pourrait brancher SON agenda sur l'app.
export async function googleAuth(req, res) {
  if (!requireAuth(req, res)) return;
  if (reserveAuSite(req, res)) return;
  if (!googleConfigured()) return sendJSON(res, 400, { error: "Identifiants Google absents (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)" });
  const state = crypto.randomBytes(16).toString("hex");
  await store.counterReset(`remy:gstate:${state}`);
  await store.counterIncr(`remy:gstate:${state}`, 600); // valable 10 minutes
  return sendJSON(res, 200, { url: urlConnexion(req, state) });
}

// Retour de Google : c'est le navigateur de Sam qui arrive ici, pas un appel
// de l'app — on répond donc une page, pas du JSON.
export async function googleCallback(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "local"}`);
  const page = (titre, detail) => {
    securityHeaders(res);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<style>body{font-family:system-ui;background:#12100e;color:#efe9e2;display:grid;place-items:center;height:100dvh;margin:0;text-align:center;padding:24px}` +
        `a{color:#e07a4a}</style><div><h2>${titre}</h2><p>${detail}</p><p><a href="/">Revenir à Rémy</a></p></div>`,
    );
  };
  try {
    const state = url.searchParams.get("state") || "";
    // Un `state` inconnu ou périmé = ce n'est pas nous qui avons lancé la
    // connexion : on refuse.
    if (!/^[a-f0-9]{32}$/.test(state) || !(await store.counterGet(`remy:gstate:${state}`))) {
      return page("Connexion refusée", "Le jeton de sécurité est absent ou périmé. Relance la connexion depuis l'app.");
    }
    await store.counterReset(`remy:gstate:${state}`);
    const code = url.searchParams.get("code");
    if (!code) return page("Connexion annulée", url.searchParams.get("error") || "Aucun code reçu.");
    await echangerCode(req, code);
    return page("Agenda connecté ✓", "Rémy voit tes rendez-vous et peut t'en proposer de nouveaux.");
  } catch (err) {
    console.error("Connexion Google échouée :", err);
    return page("Connexion échouée", "Réessaie depuis l'app. Le détail est dans les logs.");
  }
}

export async function googleDeconnexion(req, res) {
  if (!requireAuth(req, res)) return;
  if (reserveAuSite(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  await deconnecter();
  return sendJSON(res, 200, { ok: true, connecte: false });
}

// Écriture d'agenda : même contrat que Motion — jamais le modèle, toujours un
// tap de Sam, et tout est annulable.
export async function applyAgenda(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const enModeRemy = sources.sourceAgendaActive() === "remy";
  if (!enModeRemy && !(await googleConnecte())) return sendJSON(res, 400, { error: "Google Calendar n'est pas connecté" });
  const demande = await lireDemandeEcriture(req);
  try {
    const r = await appliquer({
      source: "agenda",
      origine: origineDe(req, demande),
      ...demande,
      executer: async (actions) => {
        if (!enModeRemy) return appliquerAgenda(actions);
        const results = appliquerAgendaRemy(actions);
        if (results.some((x) => x?.ok && !x.dejaLa)) {
          await recalculer(demande.resume || "modification de l'agenda").catch(() => {});
        }
        return results;
      },
    });
    return sendJSON(res, 200, r);
  } catch (err) {
    return repondreEcriture(res, err, "agenda");
  }
}

export async function undoAgenda(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => ({}));
  try {
    return sendJSON(res, 200, await annuler({ source: "agenda", journalId: body.id }));
  } catch (err) {
    return repondreEcriture(res, err, "agenda");
  }
}

export async function putSetupState(req, res) {
  if (!requireAuth(req, res)) return;
  const body = await readJSON(req).catch(() => ({}));
  if (!body || typeof body !== "object" || (!body.etats && !body.convs)) {
    return sendJSON(res, 400, { error: "Rien à enregistrer" });
  }
  return sendJSON(res, 200, await store.putSetup(body));
}

// Réflexion nocturne : déclenchée par le cron Vercel (Authorization: Bearer CRON_SECRET)
// ou manuellement depuis une session authentifiée.
export async function reflectionJob(req, res) {
  // Depuis le 08/10, Rémy vit sur la tour : la réflexion de nuit y tourne, en
  // local. L'ancienne app Vercel ne relit plus rien et n'envoie plus rien chez
  // Claude toute seule (Sam, 14/10 : aucun envoi automatique au cloud).
  if (process.env.VERCEL) {
    return sendJSON(res, 410, { error: "La réflexion de nuit tourne sur la tour, plus sur Vercel." });
  }
  const secret = process.env.CRON_SECRET;
  const auth = String(req.headers.authorization || "");
  const sha = (s) => crypto.createHash("sha256").update(s).digest();
  const fromCron = Boolean(secret) && crypto.timingSafeEqual(sha(auth), sha(`Bearer ${secret}`));
  if (!fromCron && !requireAuth(req, res)) return;
  try {
    const result = await runReflection();
    return sendJSON(res, 200, result);
  } catch (err) {
    console.error("Réflexion nocturne échouée :", err);
    return sendJSON(res, 500, { error: "Réflexion nocturne échouée", message: err.message });
  }
}

// Sonde de capacité : le client choisit entre transcription serveur (qualité
// Whisper) et reconnaissance du navigateur selon la réponse.
export async function transcribeProbe(req, res) {
  if (!requireAuth(req, res)) return;
  const p = transcribeProvider();
  return sendJSON(res, 200, {
    available: Boolean(p),
    provider: p?.name || null,
    model: p?.model || null,
    // La reconnaissance vocale DU NAVIGATEUR envoie l'audio chez Google
    // (Chrome) ou Apple : un tiers. Interdite sauf accord explicite (D21).
    navigateur: process.env.TRANSCRIPTION_NAVIGATEUR === "on",
    raison: p ? null : DICTEE_INDISPONIBLE,
  });
}

// Taille maximale d'un vocal. Sur la tour : ~24 Mo (Dictée Locale en accepte
// 25, un quart d'heure d'AAC mono en fait bien moins). Sur Vercel, le corps
// d'une requête est plafonné à 4,5 Mo.
const AUDIO_MAX = process.env.VERCEL ? 4_500_000 : 24_000_000;

export async function transcribeAudio(req, res) {
  if (!requireAuth(req, res)) return;
  const url = new URL(req.url, "http://local");
  const provider = transcribeProvider();
  if (!provider) {
    return sendJSON(res, 400, {
      error: "no_provider",
      message: transcriptionCloudBloquee() ? DICTEE_INDISPONIBLE : "Aucun moteur de transcription configuré.",
    });
  }
  // Dictée dans une conversation privée (?prive=1, 27/10) : rien ne sort de la
  // tour, même avec TRANSCRIPTION_CLOUD=on. Dictée Locale seulement ; sinon
  // la tour refuse, et l'app garde le vocal.
  if (url.searchParams.get("prive") === "1" && !provider.locale) {
    return sendJSON(res, 503, { error: "prive_cloud", message: DICTEE_PRIVEE_LOCALE });
  }

  // Plafond adapté au mode appel (une transcription par prise de parole).
  const count = await store.counterIncr(`remy:rl:stt:${getIP(req)}`, 3600);
  if (count > 120) {
    return sendJSON(res, 429, { error: "rate", message: "Beaucoup de dictées d'un coup — réessaie dans un moment." });
  }

  const mime = (url.searchParams.get("type") || "audio/mp4").slice(0, 60);
  const seconds = Math.min(3600, Math.max(0, parseFloat(url.searchParams.get("dur")) || 0));

  let buffer;
  try {
    buffer = await readRawBody(req, AUDIO_MAX);
  } catch (err) {
    // Ne pas mettre toutes les erreurs dans le même sac : « trop gros » a un
    // message dédié, le reste (réseau coupé, corps malformé) est signalé tel quel.
    if (/Corps trop grand/.test(err.message || "")) {
      const mo = Math.floor(AUDIO_MAX / 1_000_000);
      return sendJSON(res, 413, { error: "too_large", message: `Enregistrement trop lourd (${mo} Mo max) : coupe-le en deux vocaux.` });
    }
    console.warn("Lecture de l'audio échouée :", err.message);
    return sendJSON(res, 400, { error: "bad_body", message: "Audio non reçu en entier — réessaie." });
  }
  if (!buffer || buffer.length < 1000) {
    return sendJSON(res, 400, { error: "empty", message: "Audio vide ou trop court." });
  }

  try {
    const text = await transcribe(buffer, mime, provider, seconds);
    // L'audio n'est pas conservé ; on journalise seulement le coût estimé.
    try {
      await store.addCostEntry({
        ts: Date.now(),
        reqId: crypto.randomUUID(),
        label: "Dictée vocale",
        kind: "dictée",
        provider: provider.name,
        model: provider.model,
        in: 0,
        out: 0,
        usd: Math.round((seconds / 60) * provider.usdPerMin * 1e6) / 1e6,
      });
    } catch (err) {
      console.warn("Coût de la dictée non journalisé :", err.message);
    }
    return sendJSON(res, 200, { text });
  } catch (err) {
    console.error("Transcription échouée :", err.message);
    return sendJSON(res, 502, {
      error: "transcribe",
      message: provider.locale
        ? "Dictée Locale ne répond pas — vérifie que l'app tourne sur la tour (icône près de l'horloge)."
        : "Transcription impossible pour le moment.",
    });
  }
}

export const DICTEE_PRIVEE_LOCALE =
  "Conversation privée : la dictée passe seulement par la Dictée Locale de ta tour, et elle n'est pas branchée (DICTEE_LOCALE_URL). Ton vocal n'est parti nulle part : tape ton message, ou branche la Dictée Locale.";

// Un mot mal transcrit, signalé depuis l'app : Dictée Locale l'apprend.
export async function postCorrectionDictee(req, res) {
  if (!requireAuth(req, res)) return;
  const body = await readJSON(req).catch(() => ({}));
  const propre = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
  const entendu = propre(body.entendu);
  const voulu = propre(body.voulu);
  if (!entendu || !voulu) return sendJSON(res, 400, { error: "vide", message: "Il faut le mot entendu et le bon mot." });
  if (entendu.length > 80 || voulu.length > 80 || entendu.split(" ").length > 4) {
    return sendJSON(res, 400, { error: "long", message: "Quelques mots seulement : surligne juste ce qui a été mal compris." });
  }
  if (entendu === voulu) return sendJSON(res, 400, { error: "identique", message: "C'est le même mot : rien à corriger." });
  try {
    const r = await corrigerDictee(entendu, voulu);
    return sendJSON(res, 200, { ok: true, ...r });
  } catch (err) {
    return sendJSON(res, err.status || 502, { error: "dictee", message: err.message });
  }
}

// Migration vers la tour : tout ce que Rémy sait, déchiffré, en un JSON. Session
// obligatoire ; jamais mis en cache. Contient le jeton Google : le script de
// migration le lit en mémoire et ne l'écrit nulle part ailleurs que dans la base.
export async function exporter(req, res) {
  if (!requireAuth(req, res)) return;
  if (reserveAuSite(req, res)) return;
  // Tout, mémoire comprise : derrière le verrou, comme la mémoire.
  if (!exigerDeverrouillage(req, res)) return;
  try {
    const tout = await store.exporterTout();
    res.setHeader("Content-Disposition", `attachment; filename="remy-export-${new Date().toISOString().slice(0, 10)}.json"`);
    return sendJSON(res, 200, tout);
  } catch (err) {
    console.error("Export échoué :", err);
    return sendJSON(res, 500, { error: "Export impossible — réessaie.", message: err.message });
  }
}

// Réglages de Sam (Lot 0) : aujourd'hui le secours Claude (D21). Effectif =
// réglage de l'app OU REMY_SECOURS_CLOUD=on sur la tour (le second ne se coupe
// pas depuis l'app : il a été posé exprès sur la machine).
// Réglages › Modèle (20/10) : le modèle local de Rémy, parmi ceux que les
// Sparks servent. Pas de Claude dans cette liste : le cloud reste réservé aux
// recherches web autorisées (V8) et au secours, s'il est allumé.
async function vueModeles({ frais = false } = {}) {
  const servis = await modelesServis({ frais });
  const actif = await modeleActif();
  const r = await store.getReglages();
  return {
    branche: glmConfigured(),
    joignable: sparksRepondent(),
    machine: machineGlm(),
    actif: { id: actif.id, libelle: libelleModele(actif.id), source: actif.source },
    choisi: r.modeleLocal || null,
    tour: process.env.REMY_GLM_MODEL || null,
    servis: servis.map((m) => ({ id: m.id, libelle: libelleModele(m.id), ...(m.fenetre ? { fenetre: m.fenetre } : {}) })),
    // Chaque Spark (REMY_SPARKS, sinon la seule adresse REMY_GLM_URL) et ce qu'elle sert.
    sparks: await sparksVues(),
  };
}

async function sparksVues() {
  const e = await sonderSparks().catch(() => null);
  return (e?.sparks || []).map((s) => ({
    nom: s.nom,
    remy: s.principale,
    ...(s.noeud ? { noeud: true } : {}),
    joignable: s.joignable,
    modeles: s.modeles.map((id) => ({ id, libelle: libelleModele(id) })),
    ...(s.erreur ? { erreur: s.erreur } : {}),
  }));
}

export async function getModeles(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, await vueModeles({ frais: true }));
}

// { id: "<modèle servi>" } pour le fixer, { id: null } pour suivre les Sparks.
export async function putModeles(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => null);
  const id = body?.id;
  if (!body || !(id === null || (typeof id === "string" && id.length > 0 && id.length <= 200))) {
    return sendJSON(res, 400, { error: 'Attendu : { "id": "<modèle servi>" }, ou { "id": null } pour suivre les Sparks' });
  }
  if (id !== null) {
    const servis = await modelesServis({ frais: true });
    if (!sparksRepondent()) {
      return sendJSON(res, 503, { error: "Les Sparks ne répondent pas : impossible de vérifier ce modèle. Réessaie quand elles sont allumées." });
    }
    if (!servis.some((m) => m.id === id)) {
      return sendJSON(res, 409, { error: `Les Sparks ne servent pas « ${id} » : choisis un modèle de la liste.` });
    }
  }
  await store.putReglages({ modeleLocal: id });
  oublierChoixModele();
  oublierFenetre(); // la taille du contexte change avec le modèle
  console.warn(`Réglage : modèle local ${id ? `« ${id} »` : "automatique (celui des Sparks)"} choisi par ${PRENOM}`);
  return sendJSON(res, 200, await vueModeles());
}

export async function getReglagesHandler(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, await vueReglages());
}

export async function putReglagesHandler(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => null);
  const secours = body?.secoursCloud;
  const circuits = body?.circuits;
  const web = body?.rechercheWeb;
  const contexte = body?.contexteCloud;
  // Recherche dans les conversations privées (recherche-privee-v1, coupée par défaut).
  const privee = body?.recherchePrivee;
  // Âge (jours) au-delà duquel « Oui » demande de confirmer une proposition (24/10).
  const peremption = body?.peremptionJours;
  const sourceTaches = body?.sourceTaches;
  const sourceAgenda = body?.sourceAgenda;
  const relireGoogle = body?.relireGoogle;
  const peremptionValide = peremption === undefined || (Number.isInteger(peremption) && peremption >= 1 && peremption <= 90);
  const sourceTachesValide = sourceTaches === undefined || ["motion", "remy"].includes(sourceTaches);
  const sourceAgendaValide = sourceAgenda === undefined || ["google", "remy"].includes(sourceAgenda);
  const booleenOuAbsent = (v) => v === undefined || typeof v === "boolean";
  const circuitsValides =
    circuits === undefined ||
    (circuits && typeof circuits === "object" && !Array.isArray(circuits) &&
      Object.entries(circuits).every(([k, v]) => k in CIRCUITS && typeof v === "boolean"));
  const rien = [secours, circuits, web, contexte, privee, peremption, sourceTaches, sourceAgenda, relireGoogle].every((v) => v === undefined);
  if (!body || rien || ![secours, web, contexte, privee, relireGoogle].every(booleenOuAbsent) || !circuitsValides || !peremptionValide || !sourceTachesValide || !sourceAgendaValide) {
    return sendJSON(res, 400, {
      error: `Attendu : secoursCloud, rechercheWeb, contexteCloud, recherchePrivee, relireGoogle (true | false), sourceTaches (motion | remy), sourceAgenda (google | remy), peremptionJours (1 à 90) et/ou { circuits: { ${Object.keys(CIRCUITS).join(" | ")}: true | false } }`,
    });
  }
  await store.putReglages({
    secoursCloud: secours,
    circuits,
    rechercheWeb: web,
    contexteCloud: contexte,
    recherchePrivee: privee,
    peremptionJours: peremption,
    sourceTaches,
    sourceAgenda,
    relireGoogle,
  });
  if (sourceTaches !== undefined || sourceAgenda !== undefined || relireGoogle !== undefined) {
    await recalculer("changement de réglage source").catch(() => {});
  }
  if (typeof privee === "boolean") console.warn(`Réglage : recherche dans les conversations privées ${privee ? "PERMISE" : "coupée"} par ${PRENOM}${privee && recherchePriveeVerrouillee() ? " (mais verrouillée sur la tour : REMY_RECHERCHE_PRIVEE=off)" : ""}`);
  if (typeof web === "boolean") console.warn(`Réglage : recherche web ${web ? "permise (sur autorisation)" : "COUPÉE"} par ${PRENOM}`);
  if (typeof contexte === "boolean") console.warn(`Réglage : envoi de contexte au cloud ${contexte ? "AUTORISÉ" : "coupé"} par ${PRENOM}`);
  // Journalisés : ce sont des choix de Sam sur ce que Rémy fait sans lui.
  if (typeof secours === "boolean") console.warn(`Réglage : secours Claude ${secours ? "ACTIVÉ" : "coupé"} par ${PRENOM}`);
  for (const [k, v] of Object.entries(circuits || {})) console.warn(`Réglage : circuit « ${CIRCUITS[k]} » ${v ? "allumé" : "COUPÉ"} par ${PRENOM}`);
  return sendJSON(res, 200, await vueReglages());
}

async function vueReglages() {
  const r = await store.getReglages();
  const cloud = await reglagesCloud();
  const parEnv = process.env.REMY_SECOURS_CLOUD === "on";
  return {
    secoursCloud: parEnv || r.secoursCloud === true,
    secoursCloudReglage: r.secoursCloud === true,
    secoursCloudForceParLaTour: parEnv,
    // Sans GLM, Claude EST le cerveau : le réglage ne change rien.
    secoursCloudSansObjet: cerveau() !== "local",
    // Ce que Rémy fait sans qu'on le lui demande, circuit par circuit (J0.9).
    circuits: await etatCircuits(),
    // Recherche web (V8) : chaque recherche demande l'accord de Sam ; ce
    // réglage dit si elle existe, l'autre si le contexte part avec elle.
    rechercheWeb: cloud.rechercheWeb,
    rechercheWebCoupeeParLaTour: cloud.rechercheWebCoupeeParLaTour,
    contexteCloud: cloud.contexteCloud,
    // Recherche locale (recherche-locale-v1) : le moteur que le modèle local
    // interroge lui-même, sans carte ni Claude ; null si elle n'existe pas ici.
    rechercheLocale: cerveau() === "local" && rechercheLocaleActive() ? backendRecherche() : null,
    recherchePrivee: r.recherchePrivee === true && !recherchePriveeVerrouillee() && salleBlancheActive() && rechercheLocaleActive()
      && webSansCarte(cloud),
    recherchePriveeReglage: r.recherchePrivee === true,
    recherchePriveeVerrouillee: recherchePriveeVerrouillee() || !salleBlancheActive(),
    salleBlanche: salleBlancheActive(),
    rechercheMode: modeRecherche(),
    peremptionJours: await joursPeremption(),
    sourceTaches: sources.sourceTachesActive(),
    sourceAgenda: sources.sourceAgendaActive(),
    relireGoogle: sources.relireGoogleActif(),
    tachesRemyCount: sources.compterTachesRemy().ouvertes,
    ...(() => {
      try {
        const cleIcs = lireJetonIcs({ creerSiAbsent: true });
        return {
          agendaIcsCle: cleIcs || null,
          agendaIcsUrl: cleIcs ? `/api/agenda.ics?cle=${encodeURIComponent(cleIcs)}` : null,
        };
      } catch {
        return { agendaIcsCle: null, agendaIcsUrl: null };
      }
    })(),
  };
}

export async function getCosts(req, res) {
  if (!requireAuth(req, res)) return;
  const entries = await store.listCostEntries();
  const now = Date.now();
  const startOfDay = debutJour(now); // minuit à Paris, pas minuit UTC du serveur
  const totals = { today: 0, days7: 0, days30: 0, all: 0 };
  for (const e of entries) {
    const usd = e.usd || 0;
    totals.all += usd;
    if (e.ts >= startOfDay) totals.today += usd;
    if (e.ts >= now - 7 * 86400_000) totals.days7 += usd;
    if (e.ts >= now - 30 * 86400_000) totals.days30 += usd;
  }
  return sendJSON(res, 200, { entries: entries.slice(0, 200), totals });
}

// Génère un APP_PASSWORD_HASH depuis le navigateur (page /hash.html) — pratique
// depuis un téléphone. Aucune donnée n'est stockée ; pas d'authentification requise
// (l'endpoint ne révèle rien), mais limité en débit.
export async function hashPassword(req, res) {
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "origin" });
  const count = await store.counterIncr(`remy:rl:hash:${getIP(req)}`, 60);
  if (count > 10) return sendJSON(res, 429, { error: "rate", message: "Trop de tentatives, réessaie dans une minute." });

  const body = await readJSON(req).catch(() => ({}));
  const pwd = String(body.password || "");
  if (pwd.length < 8) return sendJSON(res, 400, { error: "short", message: "Vise au moins 12 caractères (8 minimum)." });

  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(pwd, salt, 64).toString("hex");
  return sendJSON(res, 200, { hash: `scrypt:${salt}:${hash}` });
}

export async function postMessage(req, res, id) {
  if (!requireAuth(req, res)) return;

  const count = await store.counterIncr(`remy:rl:msg:${getIP(req)}`, 60);
  if (count > MAX_MESSAGES_PER_MIN) {
    return sendJSON(res, 429, { error: "rate", message: "Trop de messages d'un coup, souffle un peu 😉" });
  }

  const body = await readJSON(req).catch(() => ({}));
  const text = (typeof body.text === "string" ? body.text : "").trim();
  // Les pièces jointes déjà envoyées (POST …/pieces) : leurs identifiants.
  const idsPieces = Array.isArray(body.pieces) ? [...new Set(body.pieces)] : [];
  if (!text && !idsPieces.length) return sendJSON(res, 400, { error: "Message vide" });
  if (text.length > 50_000) return sendJSON(res, 400, { error: "Message trop long" });
  if (idsPieces.length > pieces.PIECES_PAR_MESSAGE) {
    return sendJSON(res, 400, { error: "pieces", message: `${pieces.PIECES_PAR_MESSAGE} pièces jointes au plus par message.` });
  }

  // Une réponse s'écrit encore dans ce fil : elle enregistre la conversation
  // entière en finissant, et effacerait ce message. On la laisse finir.
  if (!(await attendreFin(id))) {
    return sendJSON(res, 409, {
      error: "occupe",
      message: "Rémy répond encore dans cette conversation — attends la fin, ou interromps-le.",
    });
  }
  // Relue APRÈS l'attente : elle contient la réponse qui vient de finir.
  const conv = await store.getConversation(id);
  if (!conv) return sendJSON(res, 404, { error: "Conversation introuvable" });

  // Chaque pièce doit être de CE fil, rangée, et pas déjà dans un message.
  const jointes = [];
  for (const pid of idsPieces) {
    let p = null;
    try {
      p = pieces.idPieceValide(pid) && !pieces.estJointe(conv, pid) ? pieces.lire(id, pid) : null;
    } catch (err) {
      console.warn("Pièce jointe illisible :", err.code || err.message);
    }
    if (!p) return sendJSON(res, 400, { error: "pieces", message: "Une pièce jointe n'est plus sur la tour (ou déjà envoyée) : rejoins-la. Rien n'est parti." });
    jointes.push(pieces.pourMessage(p.fiche));
  }

  // Rémy attendait un accord pour chercher sur le web : « oui » / « non » y
  // répond (l'app déjà installée n'a pas encore les boutons). Toute autre
  // question remplace la demande, qui expire.
  const derniere = conv.messages.at(-1);
  const attente = derniere?.role === "assistant" && derniere.autorisation?.statut === "en_attente" ? derniere.autorisation : null;
  if (attente && !jointes.length) {
    const accord = lireAccordWeb(text);
    if (accord !== null) {
      const index = conv.messages.length - 1;
      attente.statut = accord ? "acceptee" : "refusee";
      conv.messages.push({ role: "user", content: text });
      conv.updatedAt = Date.now();
      await store.putConversation(conv);
      return streamReply(res, conv, { reprise: { accord, index, requete: attente.requete, contexte: attente.contexte === true, parTexte: true }, session: conv.session || null });
    }
    attente.statut = "expiree";
  }

  conv.messages.push({ role: "user", content: text, ...(jointes.length ? { pieces: jointes } : {}) });
  // Titre provisoire immédiat (extrait du message) ; le vrai titre — un résumé
  // généré par un mini-modèle — arrive à la fin de la première réponse.
  const autoTitle = conv.messages.length === 1 && !conv.renamed;
  if (autoTitle) {
    const t = text || jointes.map((p) => p.nom).join(", ");
    conv.title = t.length > 60 ? t.slice(0, 57) + "…" : t;
  }
  conv.updatedAt = Date.now();
  await store.putConversation(conv);
  // Compter le message ne doit jamais empêcher de répondre : c'est une mesure,
  // pas une fonction.
  store.noterMessage().catch((e) => console.warn("Activité non enregistrée :", e.message));

  return streamReply(res, conv, { call: Boolean(body.call), autoTitle, session: conv.session || null });
}

// Réponse de Sam à une demande d'autorisation (recherche web, V8) : la
// réponse suit en flux, comme un message. Seule la DERNIÈRE demande du fil
// peut être acceptée — une question posée depuis l'a remplacée.
export async function repondreAutorisation(req, res, convId, autorisationId) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => ({}));
  if (typeof body.accord !== "boolean") return sendJSON(res, 400, { error: "Attendu : { accord: true | false }" });
  if (!(await attendreFin(convId))) {
    return sendJSON(res, 409, { error: "occupe", message: "Rémy répond encore dans cette conversation — attends la fin." });
  }
  const conv = await store.getConversation(convId);
  if (!conv) return sendJSON(res, 404, { error: "Conversation introuvable" });
  const index = conv.messages.findIndex((m) => m?.autorisation?.id === autorisationId);
  if (index < 0) return sendJSON(res, 404, { error: "introuvable", message: "Demande introuvable dans cette conversation" });
  const a = conv.messages[index].autorisation;
  if (a.statut !== "en_attente") {
    return sendJSON(res, 409, { error: "deja", message: a.statut === "expiree" ? "Cette demande a expiré : repose ta question." : "Tu as déjà répondu à cette demande." });
  }
  if (index !== conv.messages.length - 1) {
    a.statut = "expiree";
    await store.putConversation(conv);
    return sendJSON(res, 409, { error: "expiree", message: "Cette demande a expiré : repose ta question." });
  }
  a.statut = body.accord ? "acceptee" : "refusee";
  conv.updatedAt = Date.now();
  await store.putConversation(conv);
  console.warn(`Recherche web ${body.accord ? "AUTORISÉE" : "refusée"} par ${PRENOM}${a.contexte ? " (avec contexte)" : " (question seule)"}`);
  return streamReply(res, conv, { reprise: { accord: body.accord, index, requete: a.requete, contexte: a.contexte === true }, session: conv.session || null });
}

// « Interrompre » : coupe la réponse en cours de CE fil. Rend la main une fois
// la réponse partielle enregistrée — le client peut alors envoyer son message
// suivant sans risque de l'écraser. Rien en cours : ce n'est pas une erreur.
// POST /api/conversations/:id/compacter (19/10) : résumer le début du fil
// maintenant (GLM local, jamais Claude). Rien n'est effacé.
export async function compacterConversation(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  if (generationEnCours(id)) return sendJSON(res, 409, { error: "Rémy répond encore dans ce fil : compacte une fois sa réponse finie." });
  try {
    return sendJSON(res, 200, await compacter(id));
  } catch (err) {
    if (err.status === 404) return sendJSON(res, 404, { error: err.message });
    const code = noterIncident({ type: "compactage", conversation: id, erreur: err });
    return sendJSON(res, 502, { error: err.message || "Compactage impossible.", code });
  }
}

// --- Les règles de Rémy (19/10) : « avant une sortie, me raser » --------------

// POST /api/conversations/:id/propositions/:pid/regle : Sam valide la règle proposée.
export async function validerRegleProposee(req, res, convId, propositionId) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    return sendJSON(res, 200, await validerRegle({ convId, propositionId: decodeURIComponent(propositionId) }));
  } catch (err) {
    return repondreEcriture(res, err, "proposition");
  }
}

// --- Le cerveau relié à la vie (nuit du 24/10) ---------------------------------

// POST /api/conversations/:id/propositions/:pid/carnet : Sam valide les courses
// ou le rappel proposés par Rémy (liste_ajouter, rappel_creer).
export async function validerCarnetPropose(req, res, convId, propositionId) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    return sendJSON(res, 200, await validerCarnet({ convId, propositionId: decodeURIComponent(propositionId) }));
  } catch (err) {
    return repondreEcriture(res, err, "carnet");
  }
}

// GET /api/priorites : la liste en vigueur, « négligée depuis N jours », les versions passées.
// PUT /api/priorites { priorites: [{ id?, titre, pourquoi, mots?, projetMotion?, projetNom?, confirmee? }], base, ecartees? } :
// une version de plus, dans l'ordre (priorites-v2 : les `confirmee` forment le classement) ;
// une clé absente (lien, confirmation, pistes écartées) = inchangé.
export async function priorites(req, res) {
  if (!requireAuth(req, res)) return;
  try {
    if (req.method === "PUT") {
      if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
      const body = await readJSON(req).catch(() => null);
      const a = (cle) => Boolean(body) && Object.prototype.hasOwnProperty.call(body, cle);
      enregistrerPriorites(body?.priorites, {
        base: body?.base, appareil: req.appareil?.nom || null,
        // Clé absente = inchangé (l'app d'avant ne l'envoie pas).
        ecartees: a("ecartees") ? body.ecartees : undefined,
      });
    }
    const lu = lirePriorites();
    const ctx = await contextePriorites().catch(() => null);
    const detail = new Map((ctx?.detail || []).map((d) => [d.id, d]));
    return sendJSON(res, 200, {
      version: lu.version,
      majA: lu.majA,
      classeA: lu.classeA,
      ecartees: lu.ecartees,
      priorites: lu.priorites.map((p) => {
        const d = detail.get(p.id);
        return { ...p, joursSans: d?.joursSans ?? null, neglige: Boolean(d?.neglige), constat: d?.constat || null, derniereActivite: d?.derniereActivite || null };
      }),
      historique: historiquePriorites(),
    });
  } catch (err) {
    if (err instanceof ErreurPriorites) return sendJSON(res, err.statut, { error: "priorites", message: err.message });
    throw err;
  }
}

// GET /api/priorites/proposition (priorites-v2) : « Ce que Rémy a compris ».
// Une proposition de classement calculée sans IA sur ce que la tour a déjà :
// Motion (sa liste en cache, les projets relus toutes les 10 min au plus),
// les dossiers et leurs idées, les tâches cochées depuis Rémy, et les
// priorités écrites. Rien n'est gardé : c'est une hypothèse, que seul Sam
// change en classement (PUT /api/priorites, priorités `confirmee`).
export async function propositionPriorites(req, res) {
  if (!requireAuth(req, res)) return;
  const maintenant = Date.now();
  const lu = lirePriorites();
  const [taches, projets] = await Promise.allSettled([
    sources.tachesActives() ? lent(sources.taches({ maintenant })) : Promise.resolve(null),
    sources.tachesActives() ? lent(sources.projets({ maintenant })) : Promise.resolve(null),
  ]);
  let dossiers = [];
  let coches = [];
  try {
    const d = db();
    dossiers = d.prepare(`SELECT d.id, d.nom, d.parent, d.projet_motion AS projetMotion,
        MAX(d.maj_a, COALESCE(MAX(n.maj_a), 0), COALESCE((SELECT MAX(r.maj_a) FROM rattachements r WHERE r.dossier = d.id), 0)) AS dernier,
        SUM(CASE WHEN n.fait = 0 AND n.supprime = 0 THEN 1 ELSE 0 END) AS ouvertes
      FROM dossiers d LEFT JOIN notes_dossier n ON n.dossier = d.id WHERE d.supprime = 0 GROUP BY d.id`).all();
    for (const r of d.prepare("SELECT ts, actions FROM journal WHERE ts >= ? AND annule = 0 AND source = 'motion' AND etat IN ('appliquee', 'appliquee_partiellement') ORDER BY ts DESC LIMIT 400").all(maintenant - 90 * 86_400_000)) {
      let actions = [];
      try {
        actions = JSON.parse(r.actions || "[]");
      } catch {}
      for (const a of Array.isArray(actions) ? actions : []) if (a?.projet) coches.push({ a: r.ts, projet: String(a.projet) });
    }
  } catch (err) {
    console.warn("Proposition de priorités : base de la tour illisible :", err.message);
  }
  const classe = lu.priorites.filter((x) => x.classee === true);
  const p = proposerClassement({
    maintenant,
    taches: (val(taches) || []).map(normTache).filter(Boolean),
    projets: val(projets)?.projets?.map((x) => ({ id: x.id, nom: x.nom, statut: x.statut })) || null,
    dossiers, coches,
    declarees: lu.priorites,
    ecartees: lu.ecartees,
    classees: { priorites: classe.map((x) => x.id), projets: classe.map((x) => x.projetMotion).filter(Boolean) },
  });
  return sendJSON(res, 200, {
    ...p,
    calculeA: maintenant,
    version: lu.version,
    classeA: lu.classeA,
    motion: sources.tachesActives() ? (taches.status === "rejected" ? "erreur" : "ok") : "off",
  });
}

// GET /api/propositions/attente : ce qui attend un « oui » de Sam hors du chat —
// les propositions des règles (fils de Rémy) et les sujets de plus proposés pour
// la nuit. L'iPhone en fait des notifications actionnables (Oui / Plus tard).
export async function propositionsEnAttente(req, res) {
  if (!requireAuth(req, res)) return;
  const maintenant = Date.now();
  const sortie = [];
  try {
    for (const c of await store.listConversations()) {
      // Le fil des règles seulement : une carte du chat est déjà sous les yeux de Sam.
      if (c.systeme !== "regles") continue;
      const conv = etatsPropositions(await store.getConversation(c.id));
      (conv?.messages || []).forEach((m) => {
        const p = m?.proposal;
        if (!p?.id || (p.statut && p.statut !== "en_attente") || !["motion", "agenda"].includes(p.source || "motion")) return;
        // Périmée : toutes ses échéances sont passées, un « oui » ne servirait plus.
        const echeances = (p.actions || []).map((a) => Date.parse(a.echeance || a.debut || "")).filter(Number.isFinite);
        if (echeances.length && echeances.every((e) => e < maintenant)) return;
        const lignes = (p.actions || []).map((a) => {
          const nom = a.nom || a.titre || "";
          const avant = String(a.description || "").match(/avant « .+$/)?.[0]?.replace(/\.$/, "");
          return avant ? `« ${nom} » ${avant}` : `« ${nom} »`;
        });
        sortie.push({
          id: p.id,
          origine: "regles",
          convId: c.id,
          source: p.source || "motion",
          titre: c.title || "Rémy propose",
          texte: lignes.slice(0, 3).join(" · ") + (lignes.length > 3 ? ` (+${lignes.length - 3})` : ""),
          nombre: lignes.length,
          a: conv.updatedAt || null,
        });
      });
    }
  } catch (err) {
    console.warn("Propositions en attente illisibles :", err.message);
  }
  try {
    const [sugg, focus] = await Promise.all([store.getReflectionSuggestions(), store.getReflectionFocus()]);
    const frais = sugg?.generatedAt && maintenant - sugg.generatedAt < 18 * 3_600_000;
    for (const o of frais ? sugg.options || [] : []) {
      if (!o?.sujet || String(focus?.text || "").includes(o.sujet)) continue;
      sortie.push({
        id: `nuit-${crypto.createHash("sha1").update(o.sujet).digest("hex").slice(0, 12)}`,
        origine: "nuit",
        titre: "Cette nuit, aussi ?",
        texte: o.pourquoi ? `${o.sujet} — ${o.pourquoi}` : o.sujet,
        sujet: o.sujet,
        nombre: 1,
        a: sugg.generatedAt,
      });
    }
  } catch (err) {
    console.warn("Sujets de la nuit illisibles :", err.message);
  }
  return sendJSON(res, 200, { propositions: sortie.slice(0, 20) });
}

// POST /api/propositions/nuit { sujet } : « Oui » à un sujet de plus pour la
// nuit — seulement un sujet que Rémy a lui-même proposé ; jamais deux fois.
export async function accepterSujetNuit(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const body = await readJSON(req).catch(() => null);
  const sujet = String(body?.sujet || "").trim();
  const sugg = await store.getReflectionSuggestions();
  if (!sujet || !(sugg?.options || []).some((o) => o?.sujet === sujet)) {
    return sendJSON(res, 404, { error: "nuit", message: "Ce sujet n'est plus proposé pour cette nuit." });
  }
  const focus = await store.getReflectionFocus();
  const texte = String(focus?.text || "");
  if (texte.includes(sujet)) return sendJSON(res, 200, { ok: true, deja: true, focus });
  const suite = texte ? `${texte}\nAussi : ${sujet}` : sujet;
  if (suite.length > 1000) return sendJSON(res, 409, { error: "nuit", message: "La consigne de cette nuit est déjà pleine : retire un sujet dans l'app avant d'en ajouter." });
  return sendJSON(res, 200, { ok: true, focus: await store.putReflectionFocus(suite) });
}

export async function getRegles(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, { regles: listerRegles() });
}

// PATCH /api/regles/:id { actif } — DELETE /api/regles/:id
export async function changerRegle(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    if (req.method === "DELETE") {
      supprimerRegle(decodeURIComponent(id));
      return sendJSON(res, 200, { ok: true, regles: listerRegles() });
    }
    const body = await readJSON(req).catch(() => null);
    if (typeof body?.actif !== "boolean") return sendJSON(res, 400, { error: "Attendu : { actif: true | false }" });
    reglerRegle(decodeURIComponent(id), { actif: body.actif });
    return sendJSON(res, 200, { ok: true, regles: listerRegles() });
  } catch (err) {
    return sendJSON(res, err.status || 500, { error: err.message });
  }
}

// POST /api/regles/verifier : passer maintenant (sans IA).
export async function verifierReglesHandler(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  return sendJSON(res, 200, await verifierRegles());
}

// --- La localisation (20/10) : visites et trajets envoyés par l'iPhone --------

export async function getLieux(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, lieux.vue());
}

// POST /api/lieux/evenements { evenements: [{ type: "visite" | "trajet", … }] }
export async function postEvenementsLieux(req, res) {
  if (!requireAuth(req, res)) return;
  const body = await readJSON(req, 256 * 1024).catch(() => null);
  if (!Array.isArray(body?.evenements)) return sendJSON(res, 400, { error: "Attendu : { evenements: [...] }" });
  // Les rendez-vous autour de ces visites, pour reconnaître le lieu (« Coiffeur »).
  let agenda = [];
  const arrivees = body.evenements.filter((e) => e?.type === "visite").map((e) => Number(typeof e.arrivee === "number" ? e.arrivee : Date.parse(e.arrivee))).filter(Number.isFinite);
  if (arrivees.length) {
    try {
      const items = await sources.agenda(Math.min(...arrivees) - 2 * 3_600_000, Math.max(...arrivees) + 2 * 3_600_000);
      agenda = (items || [])
        .filter((e) => e.location && e.start?.dateTime)
        .map((e) => ({ summary: e.summary, location: e.location, debut: Date.parse(e.start.dateTime), fin: Date.parse(e.end?.dateTime || "") || null }));
    } catch {}
  }
  try {
    const r = lieux.recevoir(body.evenements, { agenda });
    return sendJSON(res, 200, { ok: true, ...r, etat: lieux.etat() });
  } catch (err) {
    return sendJSON(res, err.status || 500, { error: err.message });
  }
}

// POST /api/lieux { lat, lon, nom } (nommer ici) — PATCH /api/lieux/:id { nom, rayon } — DELETE /api/lieux/:id
export async function changerLieu(req, res, id = null) {
  if (!requireAuth(req, res)) return;
  try {
    if (req.method === "DELETE") {
      if (id === "historique") lieux.effacerHistorique();
      else lieux.supprimerLieu(decodeURIComponent(id));
      return sendJSON(res, 200, lieux.vue());
    }
    const body = await readJSON(req).catch(() => ({}));
    const l = lieux.nommer({ id: id ? decodeURIComponent(id) : null, lat: body?.lat, lon: body?.lon, nom: body?.nom, rayon: body?.rayon });
    return sendJSON(res, 200, { lieu: l, ...lieux.vue() });
  } catch (err) {
    return sendJSON(res, err.status || 500, { error: err.message });
  }
}

// --- L'activité du PC (24/10) : ActivityWatch, lu sur la tour -----------------

export async function getActivitePC(req, res) {
  if (!requireAuth(req, res)) return;
  return sendJSON(res, 200, activitePC.vue());
}

// PUT /api/activite-pc { actif?, exclusions?, categories? } — DELETE /api/activite-pc (tout effacer)
export async function changerActivitePC(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    if (req.method === "DELETE") return sendJSON(res, 200, activitePC.effacer());
    const body = await readJSON(req).catch(() => null);
    if (!body || typeof body !== "object") return sendJSON(res, 400, { error: "Attendu : { actif, exclusions, categories }" });
    const v = activitePC.regler(body);
    // Allumée : un premier relevé tout de suite, court (ActivityWatch est local).
    if (body.actif === true) {
      await activitePC.collecter({ budgetMs: 8000 }).catch((err) => console.warn("Activité du PC :", err.message));
      return sendJSON(res, 200, activitePC.vue());
    }
    return sendJSON(res, 200, v);
  } catch (err) {
    return sendJSON(res, err.status || 500, { error: err.message });
  }
}

// POST /api/activite-pc/collecte : relever maintenant (sans IA).
export async function collecterActivitePC(req, res) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  try {
    const r = await activitePC.collecter({ budgetMs: 8000 });
    return sendJSON(res, 200, { releve: r, ...activitePC.vue() });
  } catch (err) {
    return sendJSON(res, err.status || 500, { error: err.message });
  }
}

export async function stopConversation(req, res, id) {
  if (!requireAuth(req, res)) return;
  if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Origine refusée" });
  const arrete = await arreterGeneration(id);
  return sendJSON(res, 200, { ok: true, arrete });
}

export * from "./studio-handlers.js";
