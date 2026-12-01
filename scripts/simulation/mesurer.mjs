// Collecteur de métriques empiriques pour les simulations de Rémy.
//
// Mesure :
//   - temps de réponse API (p50, p95, p99, max, taux d'erreur 4xx/5xx/réseau)
//   - stabilité du plan (% tâches déplacées, changements de jour, épingles respectées)
//   - échéances fermes tenues vs menacées vs cassées
//   - précision du routage de capture (courses vs tâches vs idées vs rappels + pollution agenda)
//   - frictions et anomalies détectées automatiquement

function percentile(tries, p) {
  if (!tries.length) return 0;
  const idx = Math.min(tries.length - 1, Math.max(0, Math.ceil((p / 100) * tries.length) - 1));
  return Math.round(tries[idx] * 10) / 10;
}

function normaliserChemin(chemin) {
  return String(chemin || "")
    .split("?")[0]
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "/:uuid")
    .replace(/\/(?:sim-[a-z0-9-]+|t\d+|ev-[a-z0-9-]+|cap-[a-z0-9-]+|note-[a-z0-9-]+)\b/gi, "/:id");
}

/**
 * Compare deux instantanés de planning (tableau `{ id, debut, fin?, epingle? }`).
 * Mesure la stabilité : part des tâches déplacées (> seuilMin) et respect des épingles.
 */
export function calculerStabilitePlan(avant = [], apres = [], { seuilMin = 5 } = {}) {
  const mapAvant = new Map();
  for (const p of avant || []) {
    const id = String(p?.tacheId ?? p?.id ?? "");
    const debut = typeof p?.debut === "number" ? p.debut : Date.parse(p?.debut || p?.scheduledStart || "");
    if (id && Number.isFinite(debut)) mapAvant.set(id, { debut, epingle: Boolean(p?.epingle) });
  }
  let comparees = 0;
  let deplacees = 0;
  let changeJour = 0;
  let epinglesCassees = 0;
  const decalagesMin = [];

  for (const p of apres || []) {
    const id = String(p?.tacheId ?? p?.id ?? "");
    const debut = typeof p?.debut === "number" ? p.debut : Date.parse(p?.debut || p?.scheduledStart || "");
    if (!id || !Number.isFinite(debut) || !mapAvant.has(id)) continue;
    const prev = mapAvant.get(id);
    comparees++;
    const diffMin = Math.abs(debut - prev.debut) / 60_000;
    if (diffMin > seuilMin) {
      deplacees++;
      decalagesMin.push(diffMin);
      const j1 = new Date(prev.debut).toISOString().slice(0, 10);
      const j2 = new Date(debut).toISOString().slice(0, 10);
      if (j1 !== j2) changeJour++;
      if (prev.epingle || p?.epingle) epinglesCassees++;
    }
  }

  decalagesMin.sort((a, b) => a - b);
  return {
    comparees,
    deplacees,
    pctDeplacees: comparees ? Math.round((deplacees / comparees) * 1000) / 10 : 0,
    changeJour,
    epinglesCassees,
    decalageMedianMin: decalagesMin.length ? percentile(decalagesMin, 50) : 0,
  };
}

/**
 * Évalue le respect des échéances fermes sur un ensemble de tâches et placements.
 */
export function calculerEcheancesFermes(taches = [], placements = []) {
  const finParId = new Map();
  for (const p of placements || []) {
    const id = String(p?.tacheId ?? p?.id ?? "");
    const fin = typeof p?.fin === "number" ? p.fin : Date.parse(p?.fin || p?.scheduledEnd || "");
    if (id && Number.isFinite(fin)) finParId.set(id, Math.max(finParId.get(id) || 0, fin));
  }
  let totalFermes = 0;
  let tenues = 0;
  let cassees = 0;
  let nonPlacees = 0;

  for (const t of taches || []) {
    const type = String(t?.echeanceType || t?.deadlineType || "").toLowerCase();
    if (type !== "ferme" && type !== "hard") continue;
    const ech = typeof t?.echeance === "number" ? t.echeance : Date.parse(t?.dueDate || t?.echeance || "");
    if (!Number.isFinite(ech)) continue;
    totalFermes++;
    const fin = finParId.get(String(t.id)) ?? (t.scheduledEnd ? Date.parse(t.scheduledEnd) : null);
    if (!Number.isFinite(fin)) {
      nonPlacees++;
      continue;
    }
    if (fin <= ech + 5 * 60_000) tenues++;
    else cassees++;
  }

  return {
    totalFermes,
    tenues,
    cassees,
    nonPlacees,
    tauxTenuesPct: totalFermes ? Math.round((tenues / totalFermes) * 1000) / 10 : 100,
  };
}

/**
 * Normalise une nature renvoyée par Rémy (legacy ou V2) vers les 5 classes du labo :
 * `liste`, `incubateur`, `tache`, `rdv`, `rappel`.
 */
export function normaliserClasseCapture(nature) {
  const n = String(nature || "").toLowerCase();
  if (n === "liste" || n === "courses") return "liste";
  if (n === "incubateur" || n === "idee" || n === "idée" || n === "note") return "incubateur";
  if (n === "rendez-vous" || n === "rdv" || n === "evenement") return "rdv";
  if (n === "rappel") return "rappel";
  if (n === "tache" || n === "tâche") return "tache";
  return n || "inconnu";
}

/**
 * Évalue la précision du routage sur un lot de captures `[{ id, attendu, observe }]`.
 */
export function evaluerRoutageCapture(resultats = []) {
  let total = 0;
  let corrects = 0;
  let pollutionAgenda = 0; // courses ou idées classées en tâche ou rendez-vous
  const parClasse = {};
  const erreurs = [];

  for (const r of resultats) {
    total++;
    const attendu = normaliserClasseCapture(r.attendu);
    const observe = normaliserClasseCapture(r.observe);
    parClasse[attendu] ||= { total: 0, corrects: 0 };
    parClasse[attendu].total++;
    if (attendu === observe) {
      corrects++;
      parClasse[attendu].corrects++;
    } else {
      erreurs.push({ id: r.id, attendu, observe, texte: r.texte?.slice(0, 80) });
      if ((attendu === "liste" || attendu === "incubateur") && (observe === "tache" || observe === "rdv")) {
        pollutionAgenda++;
      }
    }
  }

  return {
    total,
    corrects,
    precisionPct: total ? Math.round((corrects / total) * 1000) / 10 : 100,
    pollutionAgenda,
    parClasse,
    erreurs,
  };
}

export class CollecteurMetriques {
  constructor(nom = "simulation") {
    this.nom = nom;
    this.debutMs = Date.now();
    this.appels = [];
    this.frictions = [];
    this.indicateurs = {};
    this.capacites = [];
  }

  noterCapacites(liste = []) {
    this.capacites = [...new Set(liste)];
  }

  enregistrerAppel({ methode, chemin, status, ms, erreur = null, ia = false }) {
    const route = normaliserChemin(chemin);
    this.appels.push({ ts: Date.now(), methode, route, status, ms, erreur, ia });
    if (status >= 500 || erreur) {
      this.noterFriction("erreur_api", `${methode} ${route} -> ${erreur || status}`, { severite: "haute" });
    } else if (!ia && ms > 500) {
      this.noterFriction("latence_api", `${methode} ${route} lent (${Math.round(ms)} ms)`, { severite: "moyenne" });
    }
  }

  noterFriction(code, message, { severite = "moyenne", details = null } = {}) {
    this.frictions.push({ ts: Date.now(), code, severite, message, ...(details ? { details } : {}) });
  }

  enregistrerIndicateur(cle, valeur) {
    this.indicateurs[cle] = valeur;
  }

  resumer() {
    const durees = this.appels.filter((a) => !a.ia && a.status > 0).map((a) => a.ms).sort((a, b) => a - b);
    const dureesIa = this.appels.filter((a) => a.ia && a.status > 0).map((a) => a.ms).sort((a, b) => a - b);
    const parRoute = {};
    for (const a of this.appels) {
      const k = `${a.methode} ${a.route}`;
      parRoute[k] ||= { n: 0, erreurs: 0, durees: [] };
      parRoute[k].n++;
      if (a.status >= 500 || a.erreur) parRoute[k].erreurs++;
      parRoute[k].durees.push(a.ms);
    }
    const routes = Object.entries(parRoute).map(([route, s]) => {
      s.durees.sort((x, y) => x - y);
      return { route, appels: s.n, erreurs: s.erreurs, p50Ms: percentile(s.durees, 50), p95Ms: percentile(s.durees, 95), maxMs: percentile(s.durees, 100) };
    });

    return {
      nom: this.nom,
      dureeTotaleMs: Date.now() - this.debutMs,
      capacites: this.capacites,
      api: {
        totalAppels: this.appels.length,
        erreurs5xx: this.appels.filter((a) => a.status >= 500).length,
        erreurs4xx: this.appels.filter((a) => a.status >= 400 && a.status < 500).length,
        erreursReseau: this.appels.filter((a) => Boolean(a.erreur)).length,
        p50Ms: percentile(durees, 50),
        p95Ms: percentile(durees, 95),
        p99Ms: percentile(durees, 99),
        maxMs: percentile(durees, 100),
      },
      ia: {
        totalAppels: dureesIa.length,
        p50Ms: percentile(dureesIa, 50),
        p95Ms: percentile(dureesIa, 95),
        maxMs: percentile(dureesIa, 100),
      },
      indicateurs: this.indicateurs,
      frictions: this.frictions,
      routes: routes.sort((a, b) => b.p95Ms - a.p95Ms).slice(0, 15),
    };
  }

  genererRapportMarkdown() {
    const r = this.resumer();
    const lignes = [
      `# Rapport de simulation — ${r.nom}`,
      "",
      `- **Durée totale** : ${r.dureeTotaleMs} ms`,
      `- **Appels API** : ${r.api.totalAppels} (5xx : ${r.api.erreurs5xx}, 4xx : ${r.api.erreurs4xx}, réseau : ${r.api.erreursReseau})`,
      `- **Latence API hors IA** : p50 = ${r.api.p50Ms} ms · p95 = ${r.api.p95Ms} ms · max = ${r.api.maxMs} ms`,
      ...(r.ia.totalAppels ? [`- **Latence endpoints IA** : ${r.ia.totalAppels} appels · p50 = ${r.ia.p50Ms} ms · p95 = ${r.ia.p95Ms} ms`] : []),
      `- **Capacités serveur** : ${r.capacites.length ? r.capacites.join(", ") : "(aucune capacité V2 détectée — mode compatibilité)"}`,
      "",
      "## Indicateurs empiriques",
      "```json",
      JSON.stringify(r.indicateurs, null, 2),
      "```",
    ];
    if (r.frictions.length) {
      lignes.push("", "## Frictions et alertes détectées");
      for (const f of r.frictions) lignes.push(`- [${f.severite}] \`${f.code}\` — ${f.message}`);
    } else {
      lignes.push("", "## Frictions", "- Aucune friction bloquante détectée.");
    }
    return lignes.join("\n");
  }
}
