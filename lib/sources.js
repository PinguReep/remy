// Porte unique des sources de tâches, projets, horaires et agenda (taches-remy-v1, agenda-remy-v1).
//
// Aiguille tous les lecteurs (`dashboard`, `semaine`, `rituel`, `conseil`, `a-trancher`,
// `arbre-routes`, `regles`, `chat`, `providers`) selon les réglages `sourceTaches`
// (`"motion"` | `"remy"`) et `sourceAgenda` (`"google"` | `"remy"`), avec option
// `relireGoogle` en lecture seule pendant la transition.

import * as store from "./store.js";
import * as carnet from "./carnet.js";
import {
  motionEnabled,
  tachesMotion,
  tachesConnues as tachesMotionConnues,
  horairesMotion,
  horairesConnus as horairesMotionConnus,
  motionLuA,
  etatMotion,
  projetsMotion,
  motionSnapshot,
  listerTaches as listerTachesMotion,
  nomDeTache as nomDeTacheMotion,
} from "./motion.js";
import {
  googleConfigured,
  googleConnecte,
  agendaJournee,
  agendaSnapshot,
  agendaLisible,
} from "./google.js";
import {
  listerTachesBrutes,
  lireTacheBrute,
  compterTachesRemy,
  listerProjetsRemy,
  projetsPourOnglet,
  lireSurchargesPlan,
} from "./taches.js";
import { listerHorairesNommes, horaireParDefaut } from "./horaires-remy.js";
import * as agendaRemy from "./agenda-remy.js";
import { PRENOM } from "./profil.js";
import { TZ } from "./activite.js";

const MIN = 60_000;

export function sourceTachesActive() {
  if (process.env.REMY_SOURCE_TACHES === "remy") return "remy";
  if (process.env.REMY_SOURCE_TACHES === "motion") return "motion";
  const r = store.getReglagesSync();
  return r?.sourceTaches === "remy" ? "remy" : "motion";
}

export function sourceAgendaActive() {
  if (process.env.REMY_SOURCE_AGENDA === "remy") return "remy";
  if (process.env.REMY_SOURCE_AGENDA === "google") return "google";
  const r = store.getReglagesSync();
  return r?.sourceAgenda === "remy" ? "remy" : "google";
}

export function relireGoogleActif() {
  const r = store.getReglagesSync();
  return r?.relireGoogle !== false;
}

export function tachesActives() {
  return sourceTachesActive() === "remy" ? true : motionEnabled();
}

export function tachesEcritureActive() {
  if (sourceTachesActive() === "remy") return true;
  return Boolean(process.env.MOTION_API_KEY && process.env.MOTION_WRITE !== "off");
}

export function agendaActif() {
  return sourceAgendaActive() === "remy" ? true : googleConfigured();
}

export async function agendaEstConnecte() {
  if (sourceAgendaActive() === "remy") return true;
  return googleConnecte();
}

export function agendaEstLisible() {
  if (sourceAgendaActive() === "remy") return true;
  return agendaLisible();
}

export function etatSourceTaches() {
  if (sourceTachesActive() === "remy") {
    return {
      etat: "ok",
      source: "remy",
      luA: Date.now(),
      raison: null,
      quota: null,
    };
  }
  return etatMotion();
}

export function tachesLuesA() {
  if (sourceTachesActive() === "remy") return Date.now();
  return motionLuA();
}

// Injecté par `lib/plan.js` à l'initialisation pour éviter toute dépendance circulaire
let enrichisseurRemy = null;
export function _enregistrerEnrichisseurPlan(fn) {
  enrichisseurRemy = fn;
}

function appliquerSurchargesSurMotion(liste) {
  if (!Array.isArray(liste) || !liste.length) return liste;
  let surcharges;
  try {
    surcharges = lireSurchargesPlan();
  } catch {
    return liste;
  }
  if (!surcharges.size) return liste;
  const out = liste.map((t) => {
    if (!t?.id || !surcharges.has(String(t.id))) return t;
    const s = surcharges.get(String(t.id));
    const copie = { ...t };
    if (s.horaire) copie.horaire = s.horaire;
    if (s.echeanceType) {
      copie.echeanceType = s.echeanceType;
      copie.deadlineType = s.echeanceType === "ferme" ? "HARD" : s.echeanceType === "aucune" ? "NONE" : "SOFT";
    }
    if (s.heuresSup !== null) copie.heuresSup = s.heuresSup;
    if (typeof s.dureeMin === "number") copie.duration = s.dureeMin;
    if (Number.isFinite(s.libreA)) copie.libreA = s.libreA;
    if (Number.isFinite(s.epingleDebut)) {
      const fin = Number.isFinite(s.epingleFin) && s.epingleFin > s.epingleDebut
        ? s.epingleFin
        : s.epingleDebut + ((typeof copie.duration === "number" ? copie.duration : 30) * MIN);
      copie.epingle = { debut: s.epingleDebut, fin };
      copie.scheduledStart = new Date(s.epingleDebut).toISOString();
      copie.scheduledEnd = new Date(fin).toISOString();
      copie.pourquoi = {
        code: "epinglee",
        regle: "epinglee",
        texte: "Tu l'as placée ici.",
        details: [],
      };
    }
    return copie;
  });
  if (liste.tronquee) out.tronquee = true;
  return out;
}

/**
 * Retourne la liste des tâches ouvertes au format Motion enrichi.
 * - En mode `"remy"` : lit SQLite et attache le plan courant calculé par `cadence-moteur`.
 * - En mode `"motion"` : lit le cache/API Motion et applique les éventuelles surcharges locales.
 */
export async function taches({ frais = false, maintenant = Date.now() } = {}) {
  if (sourceTachesActive() === "remy") {
    if (enrichisseurRemy) {
      return enrichisseurRemy({ forcerRecalcul: Boolean(frais), maintenant });
    }
    return [];
  }
  const liste = await tachesMotion({ frais });
  return liste ? appliquerSurchargesSurMotion(liste) : null;
}

/**
 * Lecture synchrone sans requête réseau (dernière liste connue).
 */
export function tachesConnues({ maintenant = Date.now() } = {}) {
  if (sourceTachesActive() === "remy") {
    if (enrichisseurRemy?.synchrone) return enrichisseurRemy.synchrone({ maintenant });
    return [];
  }
  const liste = tachesMotionConnues();
  return liste ? appliquerSurchargesSurMotion(liste) : null;
}

export async function nomDeTache(id) {
  if (sourceTachesActive() === "remy") {
    const t = lireTacheBrute(id);
    return t ? t.titre : null;
  }
  return nomDeTacheMotion(id);
}

export async function listerTachesPaginees({ filtre = "tout", recherche = "", page = 1 } = {}) {
  if (sourceTachesActive() !== "remy") {
    return listerTachesMotion({ filtre, recherche, page });
  }
  const toutes = (await taches()) || [];
  const maintenant = Date.now();
  const PAR_PAGE = 100;
  const FILTRES = ["tout", "retard", "aujourdhui", "semaine", "plus_tard", "sans_echeance"];
  const f = FILTRES.includes(filtre) ? filtre : "tout";
  const cle = carnet.cleTexte(recherche);
  const filtreDe = (t) => {
    const due = t.dueDate ? Date.parse(t.dueDate) : null;
    if (!due) return "sans_echeance";
    if (due < maintenant - 3600_000) return "retard";
    if (due < maintenant + 86_400_000) return "aujourdhui";
    if (due < maintenant + 7 * 86_400_000) return "semaine";
    return "plus_tard";
  };
  const retenues = toutes
    .filter((t) => f === "tout" || filtreDe(t) === f || (f === "plus_tard" && filtreDe(t) === "sans_echeance"))
    .filter((t) => !cle || carnet.cleTexte(t.name).includes(cle) || carnet.cleTexte(t.project?.name).includes(cle))
    .sort((a, b) => (Date.parse(a.dueDate) || Infinity) - (Date.parse(b.dueDate) || Infinity));
  const pages = Math.max(1, Math.ceil(retenues.length / PAR_PAGE));
  const p = Math.min(Math.max(1, Number(page) || 1), pages);
  return {
    total: retenues.length,
    page: p,
    pages,
    incomplet: false,
    taches: retenues.slice((p - 1) * PAR_PAGE, p * PAR_PAGE).map((t) => ({
      id: t.id,
      nom: t.name,
      echeance: t.dueDate || null,
      echeance_type: t.echeanceType || "souple",
      duree_min: typeof t.duration === "number" ? t.duration : null,
      priorite: t.priority || null,
      projet: t.project?.name || null,
      horaire: t.horaire || null,
      espace: "Rémy",
    })),
  };
}

export async function projets({ maintenant = Date.now(), annoter = (x) => x } = {}) {
  if (sourceTachesActive() === "remy") {
    const ts = annoter((await taches({ maintenant })) || []);
    return projetsPourOnglet({ tachesMotionForme: ts, maintenant });
  }
  return projetsMotion({ maintenant, annoter });
}

export async function horaires() {
  if (sourceTachesActive() === "remy") {
    const def = horaireParDefaut();
    return { nom: def.nom, plages: def.plages, liste: listerHorairesNommes() };
  }
  return horairesMotion();
}

export function horairesConnus() {
  if (sourceTachesActive() === "remy") {
    const def = horaireParDefaut();
    return { nom: def.nom, plages: def.plages, liste: listerHorairesNommes() };
  }
  return horairesMotionConnus();
}

/**
 * Lit les rendez-vous sur `[debutMs, finMs[` selon `sourceAgenda` et `relireGoogle`.
 */
export async function agenda(debutMs, finMs, { tz = TZ } = {}) {
  if (sourceAgendaActive() === "remy") {
    const natifs = agendaRemy.periode(debutMs, finMs, { tz });
    if (relireGoogleActif() && (await googleConnecte().catch(() => false))) {
      const externes = await agendaJournee(debutMs, finMs).catch(() => null);
      if (Array.isArray(externes) && externes.length) {
        const idsNatifs = new Set(natifs.map((e) => String(e.id)));
        for (const ext of externes) {
          if (!ext || ext.status === "cancelled") continue;
          if (idsNatifs.has(`google-${ext.id}`) || idsNatifs.has(String(ext.id))) continue;
          natifs.push({ ...ext, externeGoogle: true });
        }
        natifs.sort((a, b) => {
          const da = Date.parse(a.start?.dateTime || `${a.start?.date}T00:00:00Z`) || 0;
          const db2 = Date.parse(b.start?.dateTime || `${b.start?.date}T00:00:00Z`) || 0;
          return da - db2;
        });
      }
    }
    return natifs;
  }
  return agendaJournee(debutMs, finMs);
}

/**
 * Extrait les plages occupées en millisecondes pour `cadence-moteur`.
 * Ignore les annulés, ceux marqués « disponible » (`transparency === "transparent"` / `occupe === false`),
 * et les journées entières sauf si elles portent explicitement `occupe === true`.
 */
export function creneauxOccupes(evenements = []) {
  const out = [];
  for (const e of Array.isArray(evenements) ? evenements : []) {
    if (!e || e.status === "cancelled" || e.transparency === "transparent" || e.occupe === false) continue;
    if (e.start?.date && !e.start?.dateTime) {
      if (e.occupe === true) {
        const d0 = Date.parse(`${e.start.date}T00:00:00Z`);
        const d1 = e.end?.date ? Date.parse(`${e.end.date}T00:00:00Z`) : d0 + 86_400_000;
        if (Number.isFinite(d0) && Number.isFinite(d1) && d1 > d0) out.push({ debut: d0, fin: d1 });
      }
      continue;
    }
    const debut = Date.parse(e.start?.dateTime || "");
    const fin = Date.parse(e.end?.dateTime || "");
    if (Number.isFinite(debut) && Number.isFinite(fin) && fin > debut) {
      out.push({ debut, fin });
    }
  }
  return out;
}

/**
 * Instantané texte des tâches et des horaires pour le contexte du chat.
 */
export async function instantaneTaches({ maintenant = Date.now() } = {}) {
  if (sourceTachesActive() !== "remy") {
    return motionSnapshot();
  }
  const liste = carnet.annoterTaches((await taches({ maintenant })) || [], { etats: new Map(), maintenant });
  const hor = listerHorairesNommes();
  const projs = listerProjetsRemy();

  const parts = [];
  if (hor.length) {
    parts.push(
      `### Horaires nommés configurés dans Rémy\n` +
        hor.map((h) => `- [${h.id}] ${h.nom} (${h.categorieVie})`).join("\n"),
    );
  }
  if (projs.length) {
    parts.push(
      `### Projets ouverts (${projs.length})\n` +
        projs.slice(0, 15).map((p) => `- [motion:${p.id}] ${p.nom}`).join("\n"),
    );
  }

  const day = 86_400_000;
  const retard = [];
  const aujourdhui = [];
  const semaine = [];
  const plusTard = [];

  const ligneDe = (t) => {
    const extras = [];
    if (t.project?.name) extras.push(t.project.name);
    if (t.horaire) extras.push(`horaire:${t.horaire}`);
    if (t.echeanceType === "ferme") extras.push("FERME");
    if (t.priority === "ASAP") extras.push("prio ASAP");
    else if (t.priority === "HIGH") extras.push("prio haute");
    if (typeof t.duration === "number") extras.push(`${t.duration} min`);
    if (t.bloqueePar?.length) extras.push(`ATTEND « ${t.bloqueePar.map((b) => b.nom).join(" », « ")} »`);
    const due = t.dueDate
      ? new Date(t.dueDate).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })
      : "sans échéance";
    return `- [${t.id}] ${t.name} (${due}${extras.length ? " · " + extras.join(" · ") : ""})`;
  };

  for (const t of liste.slice(0, 120)) {
    const due = t.dueDate ? Date.parse(t.dueDate) : null;
    const l = ligneDe(t);
    if (due && due < maintenant - 3600_000) retard.push(l);
    else if (due && due < maintenant + day) aujourdhui.push(l);
    else if (due && due < maintenant + 7 * day) semaine.push(l);
    else plusTard.push(l);
  }

  const cap = (arr, n) => arr.slice(0, n).join("\n") + (arr.length > n ? `\n- … et ${arr.length - n} autres` : "");
  if (retard.length) parts.push(`### En retard (${retard.length})\n${cap(retard, 8)}`);
  if (aujourdhui.length) parts.push(`### Aujourd'hui / demain (${aujourdhui.length})\n${cap(aujourdhui, 10)}`);
  if (semaine.length) parts.push(`### Cette semaine (${semaine.length})\n${cap(semaine, 10)}`);
  if (plusTard.length) parts.push(`### Plus tard ou sans échéance (${plusTard.length})\n${cap(plusTard, 6)}`);

  const dateStr = new Date(maintenant).toLocaleString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: TZ,
  });

  const vide = retard.length + aujourdhui.length + semaine.length + plusTard.length === 0;
  return (
    `Instantané du plan de Rémy (tâches de ${PRENOM}, gérées nativement par Rémy).\n` +
    `Nous sommes le ${dateStr}. Le préfixe [xxx] devant chaque tâche est son identifiant.\n\n` +
    `${parts.join("\n\n")}${vide ? "\n\n(Aucune tâche ouverte.)" : ""}`
  ).slice(0, 4800);
}

export async function instantaneAgenda({ maintenant = Date.now() } = {}) {
  if (sourceAgendaActive() !== "remy") {
    return agendaSnapshot();
  }
  let extra = [];
  if (relireGoogleActif() && (await googleConnecte().catch(() => false))) {
    extra = (await agendaJournee(maintenant, maintenant + 7 * 86_400_000).catch(() => [])) || [];
  }
  return agendaRemy.instantaneAgendaRemy({ maintenant, tz: TZ, extraEvenements: extra });
}

/**
 * Compte les projets actifs qui portent au moins une tâche ouverte,
 * et signale la dispersion (> 3 projets actifs en parallèle, Constitution & Déclics).
 */
export function statsDispersionProjets(tachesOuvertes = []) {
  const projetsActifs = new Set();
  for (const t of Array.isArray(tachesOuvertes) ? tachesOuvertes : []) {
    if (!t || t.completed || t.status?.isResolvedStatus) continue;
    const pid = t.project?.id || t.projetId || t.project?.name || t.projet;
    if (pid) projetsActifs.add(String(pid));
  }
  // En mode Rémy, compter aussi les projets marqués explicitement 'actif' s'ils ont des tâches
  if (sourceTachesActive() === "remy" && !projetsActifs.size) {
    const brut = listerTachesBrutes({ ouvertesSeulement: true });
    for (const b of brut) if (b.projet) projetsActifs.add(String(b.projet));
  }
  const projetsActifsCount = projetsActifs.size;
  return {
    projetsActifsCount,
    alerteDispersion: projetsActifsCount > 3,
  };
}

export { compterTachesRemy };
