// Lanceur clé en main du Labo de Simulation Empirique de Rémy.
//
// Démarre une instance 100 % isolée de `server.js` :
//   - port dédié (`3099` en CLI, ou port libre automatique avec `port: 0`)
//   - base SQLite neuve et coffre Obsidian jetable dans `%TEMP%/remy-labo-*`
//   - horloge virtuelle contrôlable (`horloge-virtuelle.mjs`)
//   - faux Motion local + faux Agenda local (jamais la vraie API Motion/Google)
//   - cerveau au choix :
//       * `mock`   (défaut) : faux serveur OpenAI-compatible déterministe rapide
//       * `hermes` : relais local strict vers Hermès (`http://127.0.0.1:8642/v1`)
//       * `sparks` : relais vers `REMY_GLM_URL` des Sparks (via `--env-file`)
//       * `custom` : toute URL OpenAI-compatible passée par `--glm-url`
//
// Usage CLI :
//   node scripts/simulation/lancer-labo.mjs --scenario entrepreneur
//   node scripts/simulation/lancer-labo.mjs --scenario tous --rapport rapport.md
//   node scripts/simulation/lancer-labo.mjs --serveur-seul --port 3099

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { demarrerFauxMotion } from "../../test/outils/faux-motion.mjs";
import { demarrerFauxCerveau, demarrerRelaisStrict } from "./faux-cerveau.mjs";
import { demarrerFauxAgenda } from "./faux-agenda.mjs";
import { creerControleurHorloge } from "./horloge-virtuelle.mjs";
import { CollecteurMetriques } from "./mesurer.mjs";
import { memoireInitialeSam, HORAIRES_NOMMES_SAM, DOMAINES_SAM } from "./donnees-sam.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RACINE = path.resolve(__dirname, "..", "..");
const CHEMIN_HORLOGE = path.join(__dirname, "horloge-virtuelle.mjs");

async function trouverPortLibre() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function construireEnvIsole({
  port,
  dossierData,
  dossierCoffre,
  fichierHorloge,
  fauxMotionUrl,
  cerveauUrl,
  cerveauToken,
  cerveauModele,
  modeSparks = false,
  strictOpenAI = false,
}) {
  // Base système minimale : aucune fuite de clés réelles (Anthropic, Motion, Google, Prod).
  const env = {};
  for (const k of ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "COMSPEC", "ComSpec", "TEMP", "TMP", "HOME", "USERPROFILE", "WINDIR", "APPDATA", "LOCALAPPDATA"]) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  Object.assign(env, {
    HOST: "127.0.0.1",
    PORT: String(port),
    REMY_ENV: modeSparks ? "simulation" : "test",
    REMY_DATA_DIR: dossierData,
    REMY_VAULT: dossierCoffre,
    REMY_PRENOM: "Sam",
    REMY_TZ: "Europe/Paris",
    REMY_CERVEAU: "local",
    REMY_SECOURS_CLOUD: "off",
    REMY_FOND_REPIT_MS: "0",
    REMY_CONSEIL_AUTO_MS: "0",
    REMY_RECHERCHE: "off",
    REMY_BROWSE: "off",
    REMY_SIM_HORLOGE_FICHIER: fichierHorloge,
    MOTION_QUOTA_MIN: "100000",
    MOTION_DELAI_MS: "5000",
  });
  if (fauxMotionUrl) {
    env.MOTION_API_KEY = "sim-faux-motion";
    env.MOTION_BASE_URL = fauxMotionUrl;
  }
  if (cerveauUrl) env.REMY_GLM_URL = cerveauUrl;
  if (cerveauToken) env.REMY_GLM_TOKEN = cerveauToken;
  if (cerveauModele) env.REMY_GLM_MODEL = cerveauModele;
  if (strictOpenAI) env.REMY_GLM_STRICT_OPENAI = "on";
  if (modeSparks && process.env.REMY_SPARKS) env.REMY_SPARKS = process.env.REMY_SPARKS;
  return env;
}

async function attendreServeur(baseUrl, enfant, logs, delaiMs = 15_000) {
  const fin = Date.now() + delaiMs;
  while (Date.now() < fin) {
    if (enfant.exitCode !== null) {
      throw new Error(`server.js s'est arrêté trop tôt (code ${enfant.exitCode}) :\n${logs.join("")}`);
    }
    try {
      const r = await fetch(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server.js n'a pas répondu sur ${baseUrl} en ${delaiMs} ms.\nLogs :\n${logs.join("")}`);
}

const ENDPOINTS_IA = /^\/api\/(capture\/analyser|capture\/extraire|conseil|conversations\/[^/]+\/messages|rappels\/analyser|jobs\/reflection)/;

/**
 * Démarre une instance isolée de Rémy prête pour les scénarios et les agents personas.
 */
export async function demarrerLabo({
  port = 0,
  cerveau = "mock", // mock | hermes | sparks | custom
  glmUrl = null,
  glmToken = null,
  glmModele = null,
  debutMs = Date.parse("2026-12-07T08:00:00Z"), // lundi 09:00 Europe/Paris
  vitesseHorloge = 0,
  latenceCerveauMs = 5,
  avecFauxMotion = true,
  avecFauxAgenda = true,
  nom = "labo",
  garderTemp = false,
} = {}) {
  const dossierTemp = fs.mkdtempSync(path.join(os.tmpdir(), "remy-labo-"));
  const dossierData = path.join(dossierTemp, "data");
  const dossierCoffre = path.join(dossierTemp, "coffre");
  const fichierHorloge = path.join(dossierTemp, "horloge.json");
  fs.mkdirSync(dossierData, { recursive: true });
  fs.mkdirSync(dossierCoffre, { recursive: true });

  const horloge = creerControleurHorloge(fichierHorloge, debutMs, { vitesse: vitesseHorloge });
  const fauxMotion = avecFauxMotion ? await demarrerFauxMotion({ pageTaille: 100 }) : null;
  const fauxAgenda = avecFauxAgenda ? await demarrerFauxAgenda() : null;

  let cerveauService = null;
  let cerveauUrl = null;
  let cerveauToken = null;
  let cerveauModele = glmModele;
  let strictOpenAI = false;

  if (cerveau === "mock") {
    cerveauService = await demarrerFauxCerveau({ latenceMs: latenceCerveauMs });
    cerveauUrl = cerveauService.url;
    cerveauModele ||= cerveauService.etat.modele;
  } else if (cerveau === "hermes") {
    const cibleUrl = glmUrl || process.env.REMY_HERMES_URL || "http://127.0.0.1:8642/v1";
    const cibleToken = glmToken || process.env.HERMES_API_KEY || process.env.REMY_HERMES_TOKEN || null;
    cerveauService = await demarrerRelaisStrict({ cibleUrl, cibleToken, modeleForce: glmModele, strictOpenAI: true });
    cerveauUrl = cerveauService.url;
    strictOpenAI = true;
  } else if (cerveau === "sparks") {
    cerveauUrl = glmUrl || process.env.REMY_GLM_URL || null;
    cerveauToken = glmToken || process.env.REMY_GLM_TOKEN || null;
    cerveauModele = glmModele || process.env.REMY_GLM_MODEL || null;
    if (!cerveauUrl) throw new Error("Mode sparks : REMY_GLM_URL absent (lance avec --env-file=%USERPROFILE%\\.remy\\remy.env).");
  } else if (cerveau === "custom") {
    if (!glmUrl) throw new Error("Mode custom : --glm-url requis.");
    cerveauService = await demarrerRelaisStrict({ cibleUrl: glmUrl, cibleToken: glmToken, modeleForce: glmModele, strictOpenAI: true });
    cerveauUrl = cerveauService.url;
    strictOpenAI = true;
  } else {
    throw new Error(`Mode cerveau inconnu : ${cerveau}`);
  }

  const portEcoute = port && port > 0 ? port : await trouverPortLibre();
  const baseUrl = `http://127.0.0.1:${portEcoute}`;
  const env = construireEnvIsole({
    port: portEcoute,
    dossierData,
    dossierCoffre,
    fichierHorloge,
    fauxMotionUrl: fauxMotion?.url || null,
    cerveauUrl,
    cerveauToken,
    cerveauModele,
    modeSparks: cerveau === "sparks",
    strictOpenAI,
  });

  const logs = [];
  const enfant = spawn(
    process.execPath,
    ["--import", pathToFileURL(CHEMIN_HORLOGE).href, path.join(RACINE, "server.js")],
    { cwd: RACINE, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  enfant.stdout.on("data", (c) => logs.push(c.toString()));
  enfant.stderr.on("data", (c) => logs.push(`[ERR] ${c.toString()}`));

  const collecteur = new CollecteurMetriques(nom);
  let version = null;
  try {
    version = await attendreServeur(baseUrl, enfant, logs);
  } catch (err) {
    enfant.kill("SIGKILL");
    await fauxMotion?.fermer().catch(() => {});
    await fauxAgenda?.fermer().catch(() => {});
    await cerveauService?.fermer().catch(() => {});
    if (!garderTemp) fs.rmSync(dossierTemp, { recursive: true, force: true });
    throw err;
  }

  const capacites = new Set(Array.isArray(version?.capacites) ? version.capacites : []);
  collecteur.noterCapacites([...capacites]);

  async function api(methode, chemin, corps = undefined, { entetes = {}, timeoutMs = 30_000, sse = false, ignorerMetrique = false } = {}) {
    const debut = performance.now();
    const ia = ENDPOINTS_IA.test(chemin);
    try {
      const r = await fetch(`${baseUrl}${chemin}`, {
        method: methode,
        headers: {
          Origin: baseUrl,
          ...(corps !== undefined ? { "Content-Type": "application/json" } : {}),
          ...entetes,
        },
        body: corps !== undefined ? JSON.stringify(corps) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (sse) {
        const brut = await r.text();
        const msTotal = Math.round((performance.now() - debut) * 10) / 10;
        if (!ignorerMetrique) collecteur.enregistrerAppel({ methode, chemin, status: r.status, ms: msTotal, ia });
        return { status: r.status, ok: r.ok, ms: msTotal, brut, events: parserSse(brut) };
      }
      const texte = await r.text();
      const ms = Math.round((performance.now() - debut) * 10) / 10;
      if (!ignorerMetrique) collecteur.enregistrerAppel({ methode, chemin, status: r.status, ms, ia });
      let body = null;
      try {
        body = texte ? JSON.parse(texte) : null;
      } catch {
        body = texte;
      }
      return { status: r.status, ok: r.ok, ms, body };
    } catch (err) {
      const ms = Math.round((performance.now() - debut) * 10) / 10;
      if (!ignorerMetrique) collecteur.enregistrerAppel({ methode, chemin, status: 0, ms, erreur: err.message, ia });
      return { status: 0, ok: false, ms, body: null, erreur: err.message };
    }
  }

  /** Initialise le profil fictif de Sam dans la base jetable (mémoire, dossiers, listes, horaires V2). */
  async function initialiserSam() {
    await api("PUT", "/api/memory", { text: memoireInitialeSam() });
    await api("PUT", "/api/listes/courses", { nom: "Courses" });
    await api("PUT", "/api/dossiers/idees", { nom: "Idées & Incubateur" });
    for (const d of DOMAINES_SAM) {
      await api("PUT", `/api/dossiers/${d.id}`, { nom: d.nom });
    }
    if (capacites.has("plan-studio-v1") || capacites.has("taches-remy-v1")) {
      await api("PUT", "/api/horaires", { horaires: HORAIRES_NOMMES_SAM }, { ignorerMetrique: true }).catch(() => {});
    }
  }

  async function fermer() {
    if (enfant.exitCode === null) {
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          enfant.kill("SIGKILL");
          resolve();
        }, 3000);
        enfant.once("close", () => {
          clearTimeout(t);
          resolve();
        });
        enfant.kill("SIGTERM");
      });
    }
    await fauxMotion?.fermer().catch(() => {});
    await fauxAgenda?.fermer().catch(() => {});
    await cerveauService?.fermer().catch(() => {});
    if (!garderTemp) fs.rmSync(dossierTemp, { recursive: true, force: true });
  }

  return {
    baseUrl,
    port: portEcoute,
    dossierTemp,
    dossierData,
    dossierCoffre,
    version,
    capacites,
    horloge,
    fauxMotion,
    fauxAgenda,
    cerveauService,
    collecteur,
    logs,
    aCapacite: (c) => capacites.has(c),
    api,
    initialiserSam,
    fermer,
  };
}

function parserSse(brut) {
  const events = [];
  for (const bloc of String(brut || "").split(/\r?\n\r?\n/)) {
    let event = "message";
    const data = [];
    for (const ligne of bloc.split(/\r?\n/)) {
      if (ligne.startsWith("event:")) event = ligne.slice(6).trim();
      else if (ligne.startsWith("data:")) data.push(ligne.slice(5).trim());
    }
    if (!data.length) continue;
    const brutData = data.join("\n");
    let json = null;
    try {
      json = JSON.parse(brutData);
    } catch {}
    events.push({ event, data: json ?? brutData });
  }
  return events;
}

// --- Point d'entrée CLI ------------------------------------------------------------

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "3099" },
      cerveau: { type: "string", default: "mock" },
      "glm-url": { type: "string" },
      "glm-modele": { type: "string" },
      scenario: { type: "string", default: "tous" },
      "serveur-seul": { type: "boolean", default: false },
      rapport: { type: "string" },
      "garder-temp": { type: "boolean", default: false },
      taches: { type: "string", default: "160" },
    },
  });

  const portNum = Number(values.port) || 0;
  if (values["serveur-seul"]) {
    const labo = await demarrerLabo({
      port: portNum,
      cerveau: values.cerveau,
      glmUrl: values["glm-url"],
      glmModele: values["glm-modele"],
      vitesseHorloge: 1,
      garderTemp: values["garder-temp"],
      nom: "serveur-interactif",
    });
    await labo.initialiserSam();
    console.log(`🧪 Labo Rémy isolé prêt sur ${labo.baseUrl}`);
    console.log(`   Cerveau : ${values.cerveau} · Données jetables : ${labo.dossierTemp}`);
    console.log(`   Capacités : ${[...labo.capacites].join(", ") || "(mode compatibilité)"}`);
    console.log("   Appuie sur Ctrl+C pour arrêter et nettoyer.");
    const arreter = async () => {
      await labo.fermer();
      process.exit(0);
    };
    process.once("SIGINT", arreter);
    process.once("SIGTERM", arreter);
    return;
  }

  const liste =
    values.scenario === "tous"
      ? ["entrepreneur", "chaos", "coevolution"]
      : values.scenario.split(",").map((s) => s.trim()).filter(Boolean);

  const chargeurs = {
    entrepreneur: async () => (await import("./scenario-entrepreneur.mjs")).executerScenarioEntrepreneur,
    chaos: async () => (await import("./scenario-chaos-surcharge.mjs")).executerScenarioChaosSurcharge,
    coevolution: async () => (await import("./scenario-coevolution-3semaines.mjs")).executerScenarioCoevolution,
  };

  const rapports = [];
  let echec = false;
  for (const nom of liste) {
    const fn = chargeurs[nom] ? await chargeurs[nom]() : null;
    if (!fn) {
      console.error(`❌ Scénario inconnu : ${nom} (attendus : entrepreneur, chaos, coevolution, tous)`);
      process.exit(1);
    }
    const labo = await demarrerLabo({
      port: liste.length === 1 ? portNum : 0,
      cerveau: values.cerveau,
      glmUrl: values["glm-url"],
      glmModele: values["glm-modele"],
      garderTemp: values["garder-temp"],
      nom: `scenario-${nom}`,
    });
    try {
      const res = await fn(labo, { nombreTaches: Number(values.taches) || 160 });
      const md = labo.collecteur.genererRapportMarkdown();
      rapports.push({ nom, ok: res.ok, resume: labo.collecteur.resumer(), markdown: md });
      console.log(`\n${res.ok ? "✅" : "❌"} Scénario « ${nom} » terminé (${labo.collecteur.resumer().dureeTotaleMs} ms)`);
      console.log(md);
      if (!res.ok) echec = true;
    } finally {
      await labo.fermer();
    }
  }

  if (values.rapport) {
    const contenu = rapports.map((r) => r.markdown).join("\n\n---\n\n");
    fs.writeFileSync(values.rapport, contenu, "utf8");
    console.log(`\n📄 Rapport écrit dans ${values.rapport}`);
  }
  if (echec) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("❌ Échec du labo :", err);
    process.exit(1);
  });
}
