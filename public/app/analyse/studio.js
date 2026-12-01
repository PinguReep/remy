// Logique pure du Studio Planification interactif (Jour / 3 Jours / Semaine) :
// normalisation tolérante de GET /api/plan + GET /api/semaine + GET /api/horaires,
// créneaux libres visibles, filtrage par horaire nommé, géométrie proportionnelle
// et accrochage au quart d'heure pour le glisser-déposer et la poignée de durée.
import { estRendezVous, finEffective, jourISO, heure, duree } from "./journee.js";
import { bornesJour, couloirs, dansLeJour, debutJourISO } from "./semaine.js";
import { cleDomaine, DOMAINES_VIE } from "../couleurs.js";

export const PX_PAR_HEURE = 72; // 18 px par quart d'heure : blocs 15 min nets et zéro collision verticale
export const PAS_MINUTES = 15;

export const HORAIRES_DEFAUT = [
  {
    id: "travail",
    nom: "Travail / Deep Work",
    domaine: "travail",
    jours: [1, 2, 3, 4, 5],
    plages: [{ debut: "09:00", fin: "12:30" }, { debut: "14:00", fin: "18:00" }],
  },
  {
    id: "terrain",
    nom: "Terrain & Appels",
    domaine: "terrain",
    jours: [1, 2, 3, 4, 5],
    plages: [{ debut: "11:30", fin: "12:30" }, { debut: "16:30", fin: "18:30" }],
  },
  {
    id: "musique",
    nom: "Musique & Studio",
    domaine: "musique",
    jours: [2, 4, 6, 7],
    plages: [{ debut: "18:30", fin: "20:30" }],
  },
  {
    id: "perso",
    nom: "Perso & Quotidien",
    domaine: "perso",
    jours: [1, 2, 3, 4, 5, 6, 7],
    plages: [{ debut: "12:30", fin: "14:00" }, { debut: "18:00", fin: "19:30" }],
  },
  {
    id: "bonheur",
    nom: "Investissements de bonheur",
    domaine: "bonheur",
    jours: [3, 6, 7],
    plages: [{ debut: "10:00", fin: "13:00" }, { debut: "15:00", fin: "18:30" }],
  },
];

const NOMS_JOURS_ISO = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"];

/** Convertit un timestamp ms, secondes, ISO ou « HH:MM » en millisecondes locales. */
export function versMs(val, jourRef = null) {
  if (val == null || val === "") return null;
  if (typeof val === "number" && Number.isFinite(val)) {
    return val > 0 && val < 1e11 ? val * 1000 : val;
  }
  const s = String(val).trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n < 1e11 ? n * 1000 : n;
  }
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm && jourRef) {
    const base = typeof jourRef === "number" ? jourRef : debutJourISO(jourRef);
    if (base != null) {
      const d = new Date(base);
      d.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
      return d.getTime();
    }
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** Convertit « 09:30 » en minutes depuis minuit (570). */
export function minutesDepuisHeureTexte(texte) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(texte || "").trim());
  if (!m) return null;
  return Math.min(24 * 60, Math.max(0, Number(m[1]) * 60 + Number(m[2])));
}

/** Nettoie un pourquoi qui annoncerait un déplacement à la même heure exacte (delta = 0). */
function nettoyerPourquoi(pourquoiBrut, debutMs) {
  if (!pourquoiBrut) return null;
  const obj = typeof pourquoiBrut === "string"
    ? { texte: pourquoiBrut }
    : (typeof pourquoiBrut === "object" ? { ...pourquoiBrut } : null);
  if (!obj || typeof obj.texte !== "string" || debutMs == null) return obj;
  const m = /^Déplacée de\s+([^\s]+)\s+(\d{1,2}:\d{2})\s*:/i.exec(obj.texte.trim());
  if (m) {
    const hActuelle = heure(debutMs);
    const jActuel = new Intl.DateTimeFormat("fr-FR", { weekday: "short" }).format(new Date(debutMs)).toLowerCase().replace(/\.$/, "");
    const jAvant = m[1].toLowerCase().replace(/\.$/, "");
    if (hActuelle === m[2] && jActuel === jAvant) {
      const details = Array.isArray(obj.details) ? [...obj.details] : [];
      obj.texte = details.shift() || "Placée au meilleur créneau disponible.";
      obj.details = details;
    }
  }
  return obj;
}

/** Normalise un bloc (placement du moteur, tâche Motion ou événement d'agenda). */
export function normaliserBlocStudio(b, jourDefaut = null) {
  if (!b || typeof b !== "object") return null;
  const debut = versMs(b.debut ?? b.start ?? b.debutPrevu, jourDefaut);
  const dureeMin = Number(b.dureeMin ?? b.duree ?? b.duration ?? 0) || null;
  let fin = versMs(b.fin ?? b.end ?? b.finPrevue, jourDefaut);
  if (debut != null && (fin == null || fin <= debut)) {
    fin = debut + Math.max(15, dureeMin || 30) * 60e3;
  }
  const rdv = b.type === "rdv" || b.type === "evenement" || b.fixe === true || estRendezVous(b);
  const tacheId = String(b.tacheId ?? b.id ?? `${b.titre || "bloc"}-${debut || 0}`);
  const id = String(b.id ?? tacheId);
  const morceau = b.morceau
    || (b.chunkIndex && b.chunkTotal > 1 ? { index: b.chunkIndex, total: b.chunkTotal } : null)
    || (Array.isArray(b.chunks) && b.chunks.length > 1 && b.chunk ? b.chunk : null);
  const dureeCreneau = debut != null && fin != null ? Math.max(5, Math.round((fin - debut) / 60e3)) : null;

  return {
    ...b,
    id,
    tacheId,
    type: rdv ? "rdv" : (debut == null ? "sans-creneau" : "tache"),
    titre: b.titre || b.nom || b.summary || "Sans titre",
    debut,
    fin,
    duree: morceau && dureeCreneau ? dureeCreneau : (dureeMin || dureeCreneau || 30),
    dureeTache: Number(b.dureeTache ?? dureeMin ?? 0) || dureeCreneau || 30,
    projet: b.projet ?? b.project?.name ?? null,
    horaire: b.horaire ?? b.horaireId ?? b.schedule ?? null,
    domaine: b.domaine || cleDomaine(b),
    epingle: Boolean(b.epingle || b.pinned || b.pourquoi?.regle === "R0"),
    enCours: Boolean(b.enCours),
    etatPlan: b.etatPlan || (b.retard || b.menacee ? "casse" : null),
    echeance: versMs(b.echeance ?? b.deadline),
    echeanceType: b.echeanceType || (b.echeance || b.deadline ? "ferme" : "aucune"),
    margeMin: typeof b.margeMin === "number" ? b.margeMin : null,
    morceau,
    bloqueePar: Array.isArray(b.bloqueePar) ? b.bloqueePar : [],
    pourquoi: nettoyerPourquoi(b.pourquoi, debut),
  };
}

/**
 * Éclate une tâche découpée en plusieurs `chunks` / `morceaux` en 1 bloc visuel
 * distinct par morceau (1/2, 2/2…), chacun à ses vraies heures `scheduledStart..scheduledEnd`,
 * tous rattachés au même `tacheId`.
 */
export function eclaterBlocsStudio(b, jourDefaut = null) {
  if (!b || typeof b !== "object") return [];
  const rdv = b.type === "rdv" || b.type === "evenement" || b.fixe === true || estRendezVous(b);
  if (rdv || b.morceau || b.chunkIndex != null) {
    const un = normaliserBlocStudio(b, jourDefaut);
    return un ? [un] : [];
  }
  const bruts = Array.isArray(b.chunks) && b.chunks.length > 1
    ? b.chunks
    : (Array.isArray(b.morceaux) && b.morceaux.length > 1 ? b.morceaux : null);
  if (!bruts) {
    const un = normaliserBlocStudio(b, jourDefaut);
    return un ? [un] : [];
  }
  const morceauxValides = bruts
    .map((c) => {
      const deb = versMs(c?.scheduledStart ?? c?.debut ?? c?.start, jourDefaut);
      const fi = versMs(c?.scheduledEnd ?? c?.fin ?? c?.end, jourDefaut);
      return deb != null && fi != null && fi > deb ? { debut: deb, fin: fi, index: c?.index ?? null } : null;
    })
    .filter(Boolean)
    .sort((x, y) => x.debut - y.debut);

  if (morceauxValides.length <= 1) {
    const un = normaliserBlocStudio(b, jourDefaut);
    return un ? [un] : [];
  }
  const tacheId = String(b.tacheId ?? b.id ?? `${b.titre || "bloc"}-${morceauxValides[0].debut}`);
  const sommeMin = Math.round(morceauxValides.reduce((s, m) => s + (m.fin - m.debut), 0) / 60e3);
  const dureeTache = Number(b.dureeMin ?? b.duree ?? b.duration ?? 0) || sommeMin;
  const total = morceauxValides.length;

  return morceauxValides.map((m, i) => normaliserBlocStudio({
    ...b,
    id: `${tacheId}#chunk-${i + 1}`,
    tacheId,
    debut: m.debut,
    fin: m.fin,
    dureeMin: Math.max(5, Math.round((m.fin - m.debut) / 60e3)),
    dureeTache,
    morceau: { index: m.index ?? (i + 1), total },
  }, jourDefaut)).filter(Boolean);
}

const JOURS_EN_PAR_ISO = [
  [1, "monday", "lun"],
  [2, "tuesday", "mar"],
  [3, "wednesday", "mer"],
  [4, "thursday", "jeu"],
  [5, "friday", "ven"],
  [6, "saturday", "sam"],
  [7, "sunday", "dim"],
];

/** Normalise la liste des horaires nommés (API { monday..sunday: [{ start, end }] } ou tableau, avec repli sur les 5 domaines). */
export function normaliserHoraires(horairesApi, planHoraires) {
  const brut = Array.isArray(horairesApi?.horaires)
    ? horairesApi.horaires
    : Array.isArray(horairesApi)
      ? horairesApi
      : Array.isArray(planHoraires)
        ? planHoraires
        : null;
  if (!brut || !brut.length) return HORAIRES_DEFAUT.map((h) => ({ ...h, plages: h.plages.map((p) => ({ ...p })) }));
  return brut.map((h, idx) => {
    const id = String(h.id || h.cle || h.slug || `horaire-${idx + 1}`);
    const nom = h.nom || h.libelle || h.titre || id;
    const domaine = h.domaine || h.categorieVie || cleDomaine({ horaire: `${id} ${nom}` }) || "travail";
    const metaDom = DOMAINES_VIE[domaine] || DOMAINES_VIE.travail;

    let jours = Array.isArray(h.jours) ? [...h.jours] : null;
    let plagesListe = Array.isArray(h.plages)
      ? h.plages.map((p) => ({ debut: p.debut || p.start || "09:00", fin: p.fin || p.end || "18:00" }))
      : null;
    let parJour = h.parJour || null;

    // Format objet par jour de lib/horaires-remy.js : { monday: [{ start, end }], ..., sunday: [] }
    if (h.plages && typeof h.plages === "object" && !Array.isArray(h.plages)) {
      parJour = {};
      const joursActifs = [];
      let premierePlage = null;
      for (const [isoNum, enKey, frKey] of JOURS_EN_PAR_ISO) {
        const listeJ = h.plages[enKey] || h.plages[frKey] || h.plages[String(isoNum)] || [];
        const normJ = Array.isArray(listeJ)
          ? listeJ.map((p) => ({ debut: p.debut || p.start || "09:00", fin: p.fin || p.end || "18:00" }))
          : [];
        parJour[frKey] = normJ;
        if (normJ.length) {
          joursActifs.push(isoNum);
          if (!premierePlage) premierePlage = normJ;
        }
      }
      if (!jours) jours = joursActifs.length ? joursActifs : [1, 2, 3, 4, 5];
      if (!plagesListe) plagesListe = premierePlage || [{ debut: "09:00", fin: "18:00" }];
    }

    return {
      id,
      nom,
      domaine,
      categorieVie: h.categorieVie || domaine,
      couleur: h.couleur || metaDom.clair,
      jours: jours || [1, 2, 3, 4, 5],
      plages: plagesListe || [{ debut: "09:00", fin: "18:00" }],
      parJour,
    };
  });
}

/** Encode un horaire au format attendu par PUT /api/horaires (`lib/horaires-remy.js`). */
export function encoderHoraireServeur(h) {
  const joursSet = new Set((h.jours || []).map((j) => Number(j)));
  const plagesActives = (h.plages || []).map((p) => ({
    start: p.debut || p.start || "09:00",
    end: p.fin || p.end || "18:00",
    debut: p.debut || p.start || "09:00",
    fin: p.fin || p.end || "18:00",
  }));
  const plagesParJour = {};
  for (const [isoNum, enKey] of JOURS_EN_PAR_ISO) {
    plagesParJour[enKey] = joursSet.has(isoNum) ? plagesActives.map((x) => ({ ...x })) : [];
  }
  return {
    id: h.id,
    nom: h.nom,
    categorieVie: h.categorieVie || h.domaine || "travail",
    domaine: h.domaine || h.categorieVie || "travail",
    couleur: h.couleur,
    plages: plagesParJour,
  };
}

/** Renvoie les plages [{ debutMin, finMin, horaire }] d'un horaire nommé pour un jour donné. */
export function plagesHoraireDuJour(horaire, debutJourMs) {
  if (!horaire || debutJourMs == null) return [];
  const d = new Date(debutJourMs);
  const jsDay = d.getDay(); // 0=dim .. 6=sam
  const isoDay = jsDay === 0 ? 7 : jsDay; // 1=lun .. 7=dim
  const code = NOMS_JOURS_ISO[jsDay];
  const enKey = JOURS_EN_PAR_ISO.find(([n]) => n === isoDay)?.[1];

  let plagesBrutes = null;
  if (horaire.parJour && typeof horaire.parJour === "object" && !horaire._modifieEditeur) {
    plagesBrutes = horaire.parJour[code] || (enKey ? horaire.parJour[enKey] : null) || horaire.parJour[String(isoDay)] || null;
  } else if (horaire.plages && typeof horaire.plages === "object" && !Array.isArray(horaire.plages)) {
    plagesBrutes = (enKey ? horaire.plages[enKey] : null) || horaire.plages[code] || null;
  } else {
    const jours = horaire.jours || [];
    const actif = jours.some((j) => j === isoDay || String(j).toLowerCase().startsWith(code));
    if (actif) plagesBrutes = horaire.plages || [];
  }
  if (!Array.isArray(plagesBrutes)) return [];
  return plagesBrutes.map((p) => {
    const debutMin = minutesDepuisHeureTexte(p.debut ?? p.start ?? p[0]);
    const finMin = minutesDepuisHeureTexte(p.fin ?? p.end ?? p[1]);
    if (debutMin == null || finMin == null || finMin <= debutMin) return null;
    return { debutMin, finMin, horaire };
  }).filter(Boolean);
}

/** Calcule les créneaux libres (>= minMinutes) entre hDebut et hFin pour un jour. */
export function creneauxLibresDuJour(items, [d0, d1], { hDebut = 9, hFin = 19, minMinutes = 30 } = {}) {
  const debutFenetre = Math.max(d0, d0 + hDebut * 3600e3);
  const finFenetre = Math.min(d1, d0 + hFin * 3600e3);
  if (finFenetre <= debutFenetre) return [];

  const occupes = (items || [])
    .filter((e) => e.debut != null && !e.fait)
    .map((e) => ({
      debut: Math.max(debutFenetre, e.debut),
      fin: Math.min(finFenetre, finEffective(e)),
    }))
    .filter((b) => b.fin > b.debut)
    .sort((a, b) => a.debut - b.debut);

  const libres = [];
  let curseur = debutFenetre;
  for (const b of occupes) {
    if (b.debut - curseur >= minMinutes * 60e3) {
      libres.push({ debut: curseur, fin: b.debut, dureeMin: Math.round((b.debut - curseur) / 60e3) });
    }
    curseur = Math.max(curseur, b.fin);
  }
  if (finFenetre - curseur >= minMinutes * 60e3) {
    libres.push({ debut: curseur, fin: finFenetre, dureeMin: Math.round((finFenetre - curseur) / 60e3) });
  }
  return libres;
}

/** Construit la liste ordonnée des jours consécutifs à afficher (1, 3 ou 7 jours). */
export function joursPeriodeStudio(ancreMs, mode = "semaine") {
  const nb = mode === "jour" ? 1 : mode === "3jours" ? 3 : 7;
  const d = new Date(ancreMs);
  let depart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (mode === "semaine") {
    // Semaine commençant aujourd'hui ou au lundi ? En pilotage opérationnel (Cron/Sunsama),
    // partir d'aujourd'hui (ou de l'ancre choisie) évite d'afficher 4 colonnes passées le vendredi !
    depart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  const res = [];
  for (let i = 0; i < nb; i++) {
    const ji = new Date(depart.getFullYear(), depart.getMonth(), depart.getDate() + i);
    const [d0, d1] = bornesJour(ji.getTime());
    res.push({ jour: jourISO(d0), debut: d0, fin: d1 });
  }
  return res;
}

/** Fusionne /api/plan, /api/semaine et /api/dashboard en un modèle unifié pour le Studio. */
export function normaliserPlanStudio({ plan, semaine, dashboard, horaires, ancreMs = Date.now(), mode = "semaine", idsCoches = new Set() } = {}) {
  const horairesNommes = normaliserHoraires(horaires, plan?.horairesNommes);
  const colonnes = joursPeriodeStudio(ancreMs, mode);
  const parJour = new Map(colonnes.map((c) => [c.jour, {
    ...c,
    items: [],
    toute: [],
    echeances: [],
    charge: null,
  }]));

  const estCoche = (b) => b.type === "tache" && (idsCoches.has(b.tacheId) || idsCoches.has(b.id));

  // 1. Base depuis /api/semaine (couvre les 7 prochains jours avec RDV + Motion/Rémy)
  for (const j of semaine?.jours || []) {
    const cible = parJour.get(j.jour);
    if (!cible) continue;
    cible.toute = [...(j.toute || [])];
    cible.echeances = (j.echeances || []).filter((t) => !idsCoches.has(String(t.id)));
    cible.charge = j.charge ? { ...j.charge } : null;
    for (const raw of j.items || []) {
      for (const b of eclaterBlocsStudio(raw, j.debut)) {
        if (!b || estCoche(b)) continue;
        if (b.debut != null && (b.debut >= cible.fin || finEffective(b) <= cible.debut)) continue;
        cible.items.push(b);
      }
    }
  }

  // 2. Enrichissement d'aujourd'hui depuis /api/dashboard si absent ou plus riche (pourquoi, etatPlan, chunks)
  const aujIso = jourISO(Date.now());
  if (dashboard && parJour.has(aujIso)) {
    const colAuj = parJour.get(aujIso);
    const metaParId = new Map();
    for (const t of [...(dashboard.taches?.aujourdHui || []), ...(dashboard.taches?.aVenir || [])]) {
      metaParId.set(String(t.id), t);
    }
    if (!colAuj.items.length) {
      for (const ev of dashboard.agenda || []) {
        if (ev.touteLaJournee) colAuj.toute.push(ev);
        else {
          const b = normaliserBlocStudio({ ...ev, type: "rdv" }, colAuj.debut);
          if (b && b.debut != null) colAuj.items.push(b);
        }
      }
      for (const t of dashboard.taches?.aujourdHui || []) {
        for (const b of eclaterBlocsStudio(t, colAuj.debut)) {
          if (b && b.debut != null && !estCoche(b) && b.debut < colAuj.fin && finEffective(b) > colAuj.debut) {
            colAuj.items.push(b);
          }
        }
      }
    } else {
      colAuj.items = colAuj.items.flatMap((it) => {
        const enrichi = metaParId.get(it.tacheId) || metaParId.get(it.id);
        if (!enrichi) return [it];
        if (!it.morceau && Array.isArray(enrichi.chunks) && enrichi.chunks.length > 1) {
          return eclaterBlocsStudio({ ...it, ...enrichi }, colAuj.debut)
            .filter((b) => b.debut != null && b.debut < colAuj.fin && finEffective(b) > colAuj.debut);
        }
        const norm = normaliserBlocStudio({
          ...enrichi,
          ...it,
          id: it.id,
          tacheId: it.tacheId,
          debut: it.debut,
          fin: it.fin,
          dureeMin: it.duree,
          dureeTache: it.dureeTache ?? enrichi.duree,
          morceau: it.morceau,
        }, colAuj.debut);
        return norm ? [norm] : [it];
      });
    }
  }

  // 3. Si /api/plan fournit `placements` (moteur cadence-moteur), il fait foi sur les tâches placées !
  if (Array.isArray(plan?.placements) && plan.placements.length > 0) {
    // Conserver les RDV fixes déjà présents par jour si `placements` ne contient que les tâches
    const placementsNorm = plan.placements.flatMap((p) => eclaterBlocsStudio(p, p.jour || null));
    const placementsOntRdv = placementsNorm.some((p) => p.type === "rdv");

    for (const col of parJour.values()) {
      if (!placementsOntRdv) {
        col.items = col.items.filter((it) => it.type === "rdv");
      } else {
        col.items = [];
      }
    }
    for (const p of placementsNorm) {
      if (p.debut == null || estCoche(p)) continue;
      const jIso = jourISO(p.debut);
      const col = parJour.get(jIso);
      if (col) col.items.push(p);
    }
  }

  // Déduplication propre et calcul de charge / créneaux libres par jour
  const jours = colonnes.map((c) => {
    const col = parJour.get(c.jour);
    const vus = new Set();
    const uniques = [];
    for (const it of col.items.sort((a, b) => (a.debut || 0) - (b.debut || 0))) {
      const cle = `${it.type}:${it.id}:${it.debut}`;
      if (vus.has(cle)) continue;
      vus.add(cle);
      uniques.push(it);
    }
    const minutesTaches = uniques.filter((x) => x.type !== "rdv").reduce((s, x) => s + Math.max(15, Math.round((finEffective(x) - x.debut) / 60e3)), 0);
    const minutesRdv = uniques.filter((x) => x.type === "rdv").reduce((s, x) => s + Math.max(15, Math.round((finEffective(x) - x.debut) / 60e3)), 0);
    const charge = col.charge || {
      taches: minutesTaches,
      rdv: minutesRdv,
      disponible: Math.max(0, 8 * 60 - minutesRdv),
    };
    return {
      ...col,
      items: uniques,
      charge,
      creneauxLibres: creneauxLibresDuJour(uniques, [col.debut, col.fin]),
    };
  });

  const nonPlacees = (plan?.nonPlacees || dashboard?.taches?.aFaire || [])
    .map((t) => normaliserBlocStudio(t))
    .filter((t) => t && !idsCoches.has(t.id));

  const risques = Array.isArray(plan?.risques) ? plan.risques : [];

  return {
    calculeA: plan?.calculeA || null,
    sourceTaches: plan?.sourceTaches || dashboard?.systeme?.taches || "motion",
    sourceAgenda: plan?.sourceAgenda || dashboard?.systeme?.agendaSource || "google",
    horairesNommes,
    jours,
    nonPlacees,
    risques,
    statsCalibration: plan?.statsCalibration || null,
  };
}

/** Filtre les blocs d'un jour selon l'horaire nommé actif (les RDV fixes restent en repère discret). */
export function filtrerBlocsHoraire(items, filtreId, horairesNommes = HORAIRES_DEFAUT) {
  if (!filtreId || filtreId === "tous") {
    return items.map((it) => ({ ...it, attenue: false }));
  }
  const horaire = horairesNommes.find((h) => h.id === filtreId || h.domaine === filtreId);
  const cibleDom = horaire?.domaine || filtreId;
  return items.map((it) => {
    if (it.type === "rdv") return { ...it, attenue: true };
    const match = it.horaire === filtreId
      || (horaire && String(it.horaire || "").toLowerCase() === horaire.nom.toLowerCase())
      || it.domaine === cibleDom;
    return { ...it, attenue: !match };
  });
}

/** Bornes d'heures [h0, h1] communes à toutes les colonnes affichées (au moins 8 h – 20 h). */
export function bornesHeuresStudio(jours) {
  let minH = 8;
  let maxH = 20;
  for (const j of jours || []) {
    for (const it of j.items || []) {
      if (it.debut == null) continue;
      const d = new Date(it.debut);
      const f = new Date(finEffective(it));
      minH = Math.min(minH, d.getHours());
      const fh = f.getDate() !== d.getDate() ? 23 : f.getHours() + (f.getMinutes() > 0 ? 1 : 0);
      maxH = Math.max(maxH, fh);
    }
  }
  return [Math.max(6, minH), Math.min(24, Math.max(maxH, minH + 8))];
}

/** Calcule la géométrie verticale et horizontale des blocs d'une colonne de jour (zéro chevauchement vertical sur blocs courts). */
export function disposerColonneJour(jour, [h0, h1], pxParHeure = PX_PAR_HEURE) {
  const [d0, d1] = [jour.debut, jour.fin];
  const valides = (jour.items || []).filter((e) => e.debut != null);
  const decoupes = valides.map((e) => dansLeJour(e, [d0, d1]));
  const places = couloirs(decoupes);
  const pxMin = pxParHeure / 60;

  return decoupes.map((d, idx) => {
    const source = valides[idx];
    const p = places.get(`${d.type}:${d.id}`) || { index: 0, total: 1 };
    const minDebut = (d.debut - d0) / 60e3;
    const minFin = Math.max(minDebut + 5, (finEffective(d) - d0) / 60e3);
    const topPx = Math.max(0, Math.round((minDebut - h0 * 60) * pxMin));
    const basPx = Math.max(topPx + 8, Math.round((minFin - h0 * 60) * pxMin));
    const ecart = basPx - topPx >= 10 ? 2 : 1;
    const height = Math.max(6, basPx - topPx - ecart);
    return {
      bloc: source,
      top: topPx,
      height,
      compact: height < 30,
      indexCouloir: p.index,
      totalCouloirs: p.total,
    };
  });
}

/** Arrondit un timestamp ms au multiple de `pasMin` minutes le plus proche. */
export function arrondirMinutes(ms, pasMin = PAS_MINUTES) {
  const pasMs = pasMin * 60e3;
  return Math.round(ms / pasMs) * pasMs;
}

/** Calcule le créneau cible (jour + heure accrochée à 15 min) pendant un glisser-déposer. */
export function cibleGlissementGrille({ clientX, clientY, rectCols, jours, h0, h1, pxParHeure = PX_PAR_HEURE, decalageY = 14, dureeMin = 30 }) {
  if (!rectCols || !jours?.length || rectCols.width <= 0) return null;
  const ratioX = Math.max(0, Math.min(0.9999, (clientX - rectCols.left) / rectCols.width));
  const idxJour = Math.min(jours.length - 1, Math.max(0, Math.floor(ratioX * jours.length)));
  const jourCible = jours[idxJour];

  const yRel = Math.max(0, clientY - rectCols.top - decalageY);
  const minutesDepuisH0 = (yRel / pxParHeure) * 60;
  const minBrut = h0 * 60 + minutesDepuisH0;
  const minArrondi = Math.round(minBrut / PAS_MINUTES) * PAS_MINUTES;
  const minBorne = Math.max(h0 * 60, Math.min(h1 * 60 - Math.max(15, dureeMin), minArrondi));

  const debut = jourCible.debut + minBorne * 60e3;
  const fin = debut + Math.max(15, dureeMin) * 60e3;
  return {
    idxJour,
    jour: jourCible.jour,
    debut,
    fin,
    dureeMin: Math.max(15, dureeMin),
    libelle: `${heure(debut)} – ${heure(fin)}`,
  };
}

/** Calcule la nouvelle durée (en minutes, par pas de 15 min) lors de l'étirement de la poignée basse. */
export function cibleRedimensionnementBloc({ clientY, rectCol, debutMs, jourDebutMs, h0, h1, pxParHeure = PX_PAR_HEURE }) {
  if (!rectCol || debutMs == null) return null;
  const yRel = Math.max(0, clientY - rectCol.top);
  const minFinBrut = h0 * 60 + (yRel / pxParHeure) * 60;
  const minDebut = (debutMs - jourDebutMs) / 60e3;
  const dureeBrute = minFinBrut - minDebut;
  const dureeMin = Math.max(15, Math.min((h1 - h0) * 60, Math.round(dureeBrute / PAS_MINUTES) * PAS_MINUTES));
  const fin = debutMs + dureeMin * 60e3;
  return {
    debut: debutMs,
    fin,
    dureeMin,
    libelle: `${heure(debutMs)} – ${heure(fin)} (${duree(dureeMin)})`,
  };
}
