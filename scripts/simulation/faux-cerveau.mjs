// Faux cerveau local OpenAI-compatible + Relais OpenAI strict (pour Hermès / proxys).
//
// Deux modes sur 127.0.0.1:<port>/v1 (donc modeleLocalChezToi() === true) :
//   1. `demarrerFauxCerveau()` : simulateur déterministe ultra-rapide qui comprend
//      les prompts de Rémy (routeur, analyse de captures multi-intentions, conseil
//      du moment, chat SSE avec appels d'outils), gère latence et pannes injectables,
//      et trace chaque requête pour le collecteur de métriques.
//   2. `demarrerRelaisStrict({ cibleUrl, cibleToken, modele })` : adaptateur local
//      qui retire `chat_template_kwargs` / `reasoning_effort` si le serveur cible
//      (ex. Hermès gateway sur 127.0.0.1:8642/v1 ou un proxy OpenAI strict) les
//      refuse, tout en mesurant latence et jetons et sans jamais exposer de secret.

import http from "node:http";

const ARTICLES_COURSES = /\b(tomates?|lait|oeufs?|œufs?|pain|beurre|caf[ée]|p[âa]tes|riz|poulet|fromage|pommes?|bananes?|huile|sel|sucre|farine|savon|lessive|shampoing|eau|yaourts?|salade|avocats?|l[ée]gumes|courses|supermarch[ée]|acheter)\b/i;
const INDICE_IDEE = /\b(id[ée]e|et si on|un jour|concept|lancer une? |monter une? |cr[ée]er une? app|newsletter|podcast|youtube|saas pour|business|side project|micro-saas|formation en ligne|vendre des|mon[ée]tiser|template)\b/i;
const INDICE_RDV = /\b(d[îi]ner|d[ée]jeuner|soir[ée]e|rdv|rendez-vous|appel avec|call avec|studio r[ée]serv[ée]|dentiste|m[ée]decin|garage [àa]|voir l[ée]a|voir hugo|r[ée]union)\b/i;
const INDICE_RAPPEL = /\b(rappelle[- ]moi|penser\s+(?:[àa]|au|aux)(?=\s|$)|ne pas oublier|n'oublie pas|rappel)/i;
const INDICE_CONTRAINTE = /\b(dispo seulement|disponibilit[ée]|indisponible|pas dispo|bloqu[ée] toute la)\b/i;

function extraireHeure(texte) {
  const m = String(texte || "").match(/\b(\d{1,2})\s*(?:h|:)\s*(\d{2})?\b/i);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2] || 0);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

function extraireDuree(texte) {
  const s = String(texte || "");
  const h = s.match(/\b(\d+)\s*(?:h|heures?)\b/i);
  if (h && !/\b(?:à|a)\s*\d+\s*h\b/i.test(s)) return Number(h[1]) * 60;
  const m = s.match(/\b(\d{1,3})\s*(?:min|minutes?)\b/i);
  if (m) return Number(m[1]);
  if (/\bdeux heures\b/i.test(s)) return 120;
  if (/\bune heure\b/i.test(s)) return 60;
  if (/\bdemi[- ]heure\b/i.test(s)) return 30;
  return null;
}

function decouperArticles(texte) {
  const nettoye = String(texte || "")
    .replace(/^(?:ajoute|ajouter|acheter|courses?\s*:?|il manque|prendre|il faut)\s+/i, "")
    .replace(/\s+(?:aux courses|sur la liste(?: de courses)?|en courses)\s*$/i, "");
  return nettoye
    .split(/[,;\n]|\bet\b/i)
    .map((x) => x.replace(/^(?:du|de la|de l'|des|un|une|le|la|les)\s+/i, "").trim())
    .filter((x) => x.length >= 2 && x.length <= 60)
    .slice(0, 30);
}

/** Classifie une capture brute selon les règles métier Rémy (100 % déterministe). */
export function classifierCaptureSimulee(promptTexte, { naturesPermises = null } = {}) {
  const matchDit = String(promptTexte || "").match(/Ce que .*? a dit\s*:\s*([\s\S]+)$/);
  const brut = (matchDit ? matchDit[1] : String(promptTexte || "")).trim();
  const matchAuj = String(promptTexte || "").match(/"aujourdhui"\s*:\s*"(\d{4}-\d{2}-\d{2})"/);
  const aujourdhui = matchAuj ? matchAuj[1] : "2026-12-07";
  // Utilise "idee" / "incubateur" UNIQUEMENT si le schéma/enum du serveur l'accepte.
  const supporteIdee = Array.isArray(naturesPermises)
    ? naturesPermises.includes("idee")
    : /^- idee\s*:/im.test(String(promptTexte || ""));
  const supporteIncubateur = Array.isArray(naturesPermises)
    ? naturesPermises.includes("incubateur")
    : /^- incubateur\s*:/im.test(String(promptTexte || ""));
  const natureIdee = supporteIncubateur ? "incubateur" : supporteIdee ? "idee" : "note";

  // Découpage multi-intentions si séparé par « ; » ou retours à la ligne (hors simple liste d'articles).
  const estListePure = ARTICLES_COURSES.test(brut) && !INDICE_RDV.test(brut) && !INDICE_IDEE.test(brut) && !INDICE_RAPPEL.test(brut);
  const segments = estListePure
    ? [brut]
    : brut
        .split(/\n+|(?<=[^0-9]);\s*/)
        .map((s) => s.trim())
        .filter(Boolean);

  const elements = [];
  for (const seg of segments) {
    if (ARTICLES_COURSES.test(seg) && !INDICE_IDEE.test(seg) && !INDICE_RDV.test(seg)) {
      const articles = decouperArticles(seg);
      elements.push({
        nature: "liste",
        titre: articles.slice(0, 3).join(", ") || seg.slice(0, 80),
        quand: null,
        dureeMin: null,
        liste: "Courses",
        articles: articles.length ? articles : [seg.slice(0, 80)],
        etiquettes: [],
        parent: null,
        question: null,
      });
      continue;
    }
    if (INDICE_IDEE.test(seg)) {
      elements.push({
        nature: natureIdee,
        titre: seg.replace(/^id[ée]e\s*:?\s*/i, "").trim().slice(0, 140),
        quand: null,
        dureeMin: null,
        liste: null,
        articles: [],
        etiquettes: [],
        parent: "Incubateur",
        question: null,
      });
      continue;
    }
    if (INDICE_CONTRAINTE.test(seg)) {
      elements.push({
        nature: "contrainte",
        titre: seg.slice(0, 120),
        quand: aujourdhui,
        dureeMin: null,
        liste: null,
        articles: [],
        etiquettes: [],
        parent: null,
        question: null,
      });
      continue;
    }
    if (INDICE_RDV.test(seg)) {
      const h = extraireHeure(seg);
      elements.push({
        nature: "rendez-vous",
        titre: seg.slice(0, 120),
        quand: h ? `${aujourdhui}T${h}` : aujourdhui,
        dureeMin: extraireDuree(seg) || 60,
        liste: null,
        articles: [],
        etiquettes: [],
        parent: null,
        question: h ? null : "À quelle heure ?",
      });
      continue;
    }
    if (INDICE_RAPPEL.test(seg)) {
      const h = extraireHeure(seg);
      elements.push({
        nature: "rappel",
        titre: seg.replace(/^(?:rappelle[- ]moi\s+(?:de\s+|d')?|penser\s+[àa]\s+|ne pas oublier\s+(?:de\s+|d')?)/i, "").trim().slice(0, 120) || seg.slice(0, 120),
        quand: h ? `${aujourdhui}T${h}` : null,
        dureeMin: null,
        liste: null,
        articles: [],
        etiquettes: [],
        parent: null,
        question: null,
      });
      continue;
    }
    elements.push({
      nature: "tache",
      titre: seg.slice(0, 140),
      quand: null,
      dureeMin: extraireDuree(seg),
      liste: null,
      articles: [],
      etiquettes: [],
      parent: null,
      question: null,
    });
  }
  return { elements };
}

/** Génère un conseil du moment réaliste en respectant les règles de lib/conseil.js. */
function genererConseilSimule(promptTexte) {
  let sit = null;
  const m = String(promptTexte || "").match(/Situation \(JSON\)\s*:\s*([\s\S]+)$/);
  if (m) {
    try {
      sit = JSON.parse(m[1].trim());
    } catch {}
  }
  const libre = sit?.libreAvantProchainFixeMin;
  const prochaine = (sit?.prochainesTaches || []).find((t) => !/\b(douche|m[ée]nage|aspirateur|courses|repas)\b/i.test(t.titre));
  const aFaire = (sit?.aFaireAujourdhui || []).find((t) => !/\b(douche|m[ée]nage|aspirateur|courses|repas)\b/i.test(t.titre));
  const cible = prochaine || aFaire || null;

  if (sit?.enCours) {
    return {
      conseil: `Reste sur « ${sit.enCours.titre} » jusqu'à ${sit.enCours.fin || "la fin du créneau"}, puis fais le point en 2 minutes.`,
      pourquoi: ["Créneau déjà lancé : terminer évite le coût de reprise."],
      tache: sit.enCours.nature === "rendez-vous fixe" ? null : sit.enCours.titre,
      priorite: null,
    };
  }
  if (typeof libre === "number" && libre > 0 && libre < 25) {
    return {
      conseil: `Il te reste ${libre} min avant ton prochain rendez-vous fixe : souffle ou prépare-toi tranquillement, ne lance pas de gros bloc.`,
      pourquoi: [`Seulement ${libre} min libres avant le prochain rendez-vous.`],
      tache: null,
      priorite: null,
    };
  }
  if (cible) {
    return {
      conseil: `Lance un premier domino de 5 minutes sur « ${cible.titre} » maintenant.`,
      pourquoi: [
        cible.priorite ? `Priorité ${cible.priorite}` : "Tâche prête et non bloquée",
        ...(sit?.bloquees?.length ? ["Les tâches bloquées restent écartées."] : []),
      ],
      tache: cible.titre,
      priorite: null,
    };
  }
  return {
    conseil: "Rien d'urgent ne presse ce créneau : garde cette respiration ou avance sur ce qui te donne de l'élan.",
    pourquoi: ["Aucune tâche critique libre sur ce créneau."],
    tache: null,
    priorite: null,
  };
}

function construireReponseSimulee(corps) {
  const sys = String(corps.messages?.find((m) => m.role === "system")?.content || "");
  const dernier = corps.messages?.filter((m) => m.role === "user").at(-1)?.content || "";
  const texteUser = typeof dernier === "string" ? dernier : Array.isArray(dernier) ? dernier.map((p) => p.text || "").join(" ") : "";

  if (/Tu es le routeur de Rémy OS/i.test(sys)) {
    if (/\b(m[ée]t[ée]o|cours de|actualit[ée]|prix 2026|seuil urssaf)\b/i.test(texteUser)) return "web";
    if (texteUser.length < 40) return "reflexe";
    if (/strat[ée]gie|arbitrage|burn-?out|semaine|bilan/i.test(texteUser)) return "conseil";
    return "raisonnement";
  }
  if (/Tu génères le titre d'une conversation/i.test(sys)) {
    return "Point planning de Sam";
  }
  if (/module mémoire de Rémy OS/i.test(sys)) {
    return "NO_UPDATE";
  }
  if (/ranges ce que .* vient de dire ou d'écrire en ÉLÉMENTS/i.test(sys)) {
    const naturesPermises = corps.response_format?.json_schema?.schema?.properties?.elements?.items?.properties?.nature?.enum || null;
    return JSON.stringify(classifierCaptureSimulee(`${sys}\n${texteUser}`, { naturesPermises }));
  }
  if (/Tu donnes UN conseil pour le moment présent/i.test(sys)) {
    return JSON.stringify(genererConseilSimule(texteUser));
  }
  if (/Tu aides .* à ranger ses rappels/i.test(sys)) {
    const m = texteUser.match(/Rappels\s*:\s*(\[[\s\S]*\])/);
    let lot = [];
    try {
      lot = m ? JSON.parse(m[1]) : [];
    } catch {}
    return JSON.stringify({
      propositions: lot.map((r) => ({
        id: r.id,
        etiquettes: [],
        action: /pain|lait|anniversaire|cadeau|poubelle/i.test(r.texte) ? "garder" : "tache",
      })),
    });
  }
  if (/fatigu|épuis|[ée]nergie basse|t[êe]te sous l'eau|surcharge/i.test(texteUser)) {
    return "Je note la baisse d'énergie sur plusieurs jours. On protège ta récupération ce soir et demain matin, et on allège les tâches souples sans toucher aux engagements fermes.";
  }
  return `Bien reçu. Voici l'arbitrage direct pour « ${texteUser.slice(0, 80).replace(/\s+/g, " ")} » : on sécurise d'abord les échéances fermes, on laisse les idées dans l'Incubateur, et on protège tes blocs sanctuarisés.`;
}

export async function demarrerFauxCerveau({ modele = "Sim-DeepSeek-Flash", latenceMs = 5 } = {}) {
  const etat = {
    latenceMs,
    modele,
    appels: [],
    pannes: [], // { code: 503|429|0, fois: 1, motif?: RegExp }
    tokensIn: 0,
    tokensOut: 0,
  };

  const serveur = http.createServer((req, res) => {
    let brut = "";
    req.on("data", (c) => (brut += c));
    req.on("end", async () => {
      const debut = Date.now();
      const chemin = String(req.url || "").split("?")[0];
      if (chemin.endsWith("/models") && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ object: "list", data: [{ id: etat.modele, object: "model", max_model_len: 131072 }] }));
      }
      if (!chemin.endsWith("/chat/completions") || req.method !== "POST") {
        res.writeHead(404, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Route inconnue du faux cerveau" } }));
      }

      let corps = {};
      try {
        corps = JSON.parse(brut || "{}");
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "JSON invalide" } }));
      }

      const dernier = corps.messages?.at(-1)?.content || "";
      const texte = typeof dernier === "string" ? dernier : JSON.stringify(dernier);
      const panne = etat.pannes.find((p) => p.fois > 0 && (!p.motif || p.motif.test(texte)));
      if (panne) {
        panne.fois--;
        etat.appels.push({ ts: Date.now(), stream: Boolean(corps.stream), status: panne.code, ms: Date.now() - debut });
        if (panne.code === 0) return req.socket.destroy();
        res.writeHead(panne.code, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { message: `Panne simulée ${panne.code}` } }));
      }

      if (etat.latenceMs > 0) await new Promise((r) => setTimeout(r, etat.latenceMs));

      const reponse = construireReponseSimulee(corps);
      const promptTokens = Math.max(10, Math.round(brut.length / 4));
      const completionTokens = Math.max(4, Math.round(reponse.length / 4));
      etat.tokensIn += promptTokens;
      etat.tokensOut += completionTokens;
      const usage = { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens };

      etat.appels.push({
        ts: Date.now(),
        stream: Boolean(corps.stream),
        model: corps.model || etat.modele,
        status: 200,
        ms: Date.now() - debut,
        promptTokens,
        completionTokens,
        champsProprietaires: "chat_template_kwargs" in corps,
      });

      if (!corps.stream) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            id: `sim-${etat.appels.length}`,
            object: "chat.completion",
            model: corps.model || etat.modele,
            choices: [{ index: 0, message: { role: "assistant", content: reponse }, finish_reason: "stop" }],
            usage,
          }),
        );
      }

      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
      const moitie = Math.ceil(reponse.length / 2);
      const morceaux = [reponse.slice(0, moitie), reponse.slice(moitie)].filter(Boolean);
      for (const m of morceaux) {
        res.write(`data: ${JSON.stringify({ id: `sim-${etat.appels.length}`, object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: m }, finish_reason: null }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ id: `sim-${etat.appels.length}`, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      if (corps.stream_options?.include_usage) {
        res.write(`data: ${JSON.stringify({ id: `sim-${etat.appels.length}`, object: "chat.completion.chunk", choices: [], usage })}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  await new Promise((r) => serveur.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${serveur.address().port}/v1`,
    etat,
    fermer: () => new Promise((r) => (serveur.closeAllConnections?.(), serveur.close(() => r()))),
  };
}

/**
 * Relais local OpenAI strict (sur 127.0.0.1) pour brancher un serveur OpenAI-compatible
 * (ex. Hermès gateway `http://127.0.0.1:8642/v1` ou `hermes proxy`) sur `REMY_GLM_URL`
 * sans exposer de clé ni envoyer de champs non-standard (`chat_template_kwargs`).
 */
export async function demarrerRelaisStrict({ cibleUrl, cibleToken = null, modeleForce = null, strictOpenAI = true } = {}) {
  if (!cibleUrl) throw new Error("demarrerRelaisStrict : cibleUrl requis");
  const base = String(cibleUrl).replace(/\/+$/, "");
  const etat = { appels: [], erreurs: 0 };

  const entetesCible = () => ({
    "Content-Type": "application/json",
    ...(cibleToken ? { Authorization: `Bearer ${cibleToken}` } : {}),
  });

  const serveur = http.createServer((req, res) => {
    let brut = "";
    req.on("data", (c) => (brut += c));
    req.on("end", async () => {
      const debut = Date.now();
      const chemin = String(req.url || "").replace(/^\/v1/, "");
      try {
        if (chemin === "/models" && req.method === "GET") {
          const r = await fetch(`${base}/models`, { headers: entetesCible(), signal: AbortSignal.timeout(10_000) });
          const txt = await r.text();
          res.writeHead(r.status, { "Content-Type": "application/json" });
          return res.end(txt);
        }
        let corps = JSON.parse(brut || "{}");
        if (strictOpenAI) {
          const { chat_template_kwargs: _ctk, reasoning_effort: _re, ...propre } = corps;
          corps = propre;
        }
        if (modeleForce) corps.model = modeleForce;
        const r = await fetch(`${base}${chemin}`, {
          method: req.method,
          headers: entetesCible(),
          body: JSON.stringify(corps),
          signal: AbortSignal.timeout(120_000),
        });
        etat.appels.push({ ts: Date.now(), chemin, status: r.status, stream: Boolean(corps.stream), ms: Date.now() - debut });
        const ct = r.headers.get("content-type") || "application/json";
        res.writeHead(r.status, { "Content-Type": ct });
        if (!r.body) return res.end();
        const lecteur = r.body.getReader();
        for (;;) {
          const { done, value } = await lecteur.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
        res.end();
      } catch (err) {
        etat.erreurs++;
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: `Relais strict : ${err.message}` } }));
      }
    });
  });

  await new Promise((r) => serveur.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${serveur.address().port}/v1`,
    etat,
    fermer: () => new Promise((r) => (serveur.closeAllConnections?.(), serveur.close(() => r()))),
  };
}
