// Horaires nommés de Rémy (plan-studio-v1 / taches-remy-v1).
//
// Chaque domaine de vie possède ses plages horaires hebdomadaires (lun–dim),
// sa couleur, son icône et sa `categorieVie`. Une tâche choisit son horaire
// par identifiant (ou par nom) ; `cadence-moteur` place chaque tâche dans
// son propre horaire et compte sa marge et sa charge dedans.

import { db, transaction, lireJSON } from "./db.js";

export const JOURS_ORDRE = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

const ALIAS_JOURS = {
  monday: "monday",
  lundi: "monday",
  lun: "monday",
  mon: "monday",
  "1": "monday",
  tuesday: "tuesday",
  mardi: "tuesday",
  mar: "tuesday",
  tue: "tuesday",
  "2": "tuesday",
  wednesday: "wednesday",
  mercredi: "wednesday",
  mer: "wednesday",
  wed: "wednesday",
  "3": "wednesday",
  thursday: "thursday",
  jeudi: "thursday",
  jeu: "thursday",
  thu: "thursday",
  "4": "thursday",
  friday: "friday",
  vendredi: "friday",
  ven: "friday",
  fri: "friday",
  "5": "friday",
  saturday: "saturday",
  samedi: "saturday",
  sam: "saturday",
  sat: "saturday",
  "6": "saturday",
  sunday: "sunday",
  dimanche: "sunday",
  dim: "sunday",
  sun: "sunday",
  "0": "sunday",
  "7": "sunday",
};

const JOURS_FR = {
  monday: "lundi",
  tuesday: "mardi",
  wednesday: "mercredi",
  thursday: "jeudi",
  friday: "vendredi",
  saturday: "samedi",
  sunday: "dimanche",
};

export const CATEGORIES_VIE = ["travail", "terrain", "musique", "perso", "bonheur"];

export const HORAIRES_NOMMES_DEFAUT = [
  {
    id: "travail",
    nom: "Travail / Deep Work",
    couleur: "#2F5D8A",
    icone: "laptop",
    categorieVie: "travail",
    parDefaut: true,
    ordre: 0,
    plages: {
      monday: [{ start: "09:00", end: "12:30" }, { start: "14:00", end: "18:00" }],
      tuesday: [{ start: "09:00", end: "12:30" }, { start: "14:00", end: "18:00" }],
      wednesday: [{ start: "09:00", end: "12:30" }, { start: "14:00", end: "18:00" }],
      thursday: [{ start: "09:00", end: "12:30" }, { start: "14:00", end: "18:00" }],
      friday: [{ start: "09:00", end: "12:30" }, { start: "14:00", end: "18:00" }],
      saturday: [],
      sunday: [],
    },
  },
  {
    id: "terrain",
    nom: "Terrain & Appels",
    couleur: "#D97706",
    icone: "phone",
    categorieVie: "terrain",
    parDefaut: false,
    ordre: 1,
    plages: {
      monday: [{ start: "09:30", end: "12:00" }, { start: "14:00", end: "17:30" }],
      tuesday: [{ start: "09:30", end: "12:00" }, { start: "14:00", end: "17:30" }],
      wednesday: [{ start: "09:30", end: "12:00" }, { start: "14:00", end: "17:30" }],
      thursday: [{ start: "09:30", end: "12:00" }, { start: "14:00", end: "17:30" }],
      friday: [{ start: "09:30", end: "12:00" }, { start: "14:00", end: "17:00" }],
      saturday: [],
      sunday: [],
    },
  },
  {
    id: "musique",
    nom: "Musique & Studio",
    couleur: "#7B4B94",
    icone: "music",
    categorieVie: "musique",
    parDefaut: false,
    ordre: 2,
    plages: {
      monday: [],
      tuesday: [{ start: "18:30", end: "21:00" }],
      wednesday: [],
      thursday: [{ start: "18:30", end: "21:00" }],
      friday: [],
      saturday: [{ start: "10:00", end: "13:30" }],
      sunday: [{ start: "14:00", end: "17:30" }],
    },
  },
  {
    id: "perso",
    nom: "Perso & Quotidien",
    couleur: "#10B981",
    icone: "home",
    categorieVie: "perso",
    parDefaut: false,
    ordre: 3,
    plages: {
      monday: [{ start: "12:30", end: "14:00" }, { start: "18:00", end: "20:00" }],
      tuesday: [{ start: "12:30", end: "14:00" }, { start: "18:00", end: "20:00" }],
      wednesday: [{ start: "12:30", end: "14:00" }, { start: "18:00", end: "20:00" }],
      thursday: [{ start: "12:30", end: "14:00" }, { start: "18:00", end: "20:00" }],
      friday: [{ start: "12:30", end: "14:00" }, { start: "18:00", end: "20:00" }],
      saturday: [{ start: "09:30", end: "18:30" }],
      sunday: [{ start: "10:00", end: "18:00" }],
    },
  },
  {
    id: "bonheur",
    nom: "Investissements de bonheur",
    couleur: "#EC4899",
    icone: "sparkles",
    categorieVie: "bonheur",
    parDefaut: false,
    ordre: 4,
    plages: {
      monday: [],
      tuesday: [],
      wednesday: [{ start: "19:30", end: "23:00" }],
      thursday: [],
      friday: [{ start: "19:30", end: "23:30" }],
      saturday: [{ start: "18:30", end: "23:30" }],
      sunday: [{ start: "11:00", end: "14:00" }],
    },
  },
];

function normaliserHeure(h) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(h ?? "").trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh === 24 && mm === 0) return "24:00";
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/**
 * Normalise un objet de plages hebdomadaires (clés FR ou EN, start/end ou debut/fin)
 * vers le format attendu par cadence-moteur : `{ monday: [{ start, end }], ... }`.
 */
export function normaliserPlages(brut) {
  const out = Object.fromEntries(JOURS_ORDRE.map((j) => [j, []]));
  if (!brut || typeof brut !== "object" || Array.isArray(brut)) return out;
  for (const [cle, liste] of Object.entries(brut)) {
    const jour = ALIAS_JOURS[String(cle).toLowerCase().trim()];
    if (!jour || !Array.isArray(liste)) continue;
    for (const p of liste) {
      if (!p || typeof p !== "object") continue;
      const start = normaliserHeure(p.start ?? p.debut ?? p.de);
      const end = normaliserHeure(p.end ?? p.fin ?? p.a);
      if (!start || !end || end <= start) continue;
      out[jour].push({ start, end });
    }
    out[jour].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  }
  return out;
}

export function plagesEnFrancais(plages) {
  const out = {};
  for (const j of JOURS_ORDRE) {
    out[JOURS_FR[j]] = (plages?.[j] || []).map((p) => ({ debut: p.start, fin: p.end, start: p.start, end: p.end }));
  }
  return out;
}

export function slugHoraire(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function semerSiVide(d = db()) {
  const n = d.prepare("SELECT COUNT(*) AS n FROM horaires_nommes").get().n;
  if (n > 0) return;
  const maintenant = Date.now();
  const ins = d.prepare(`
    INSERT OR IGNORE INTO horaires_nommes
      (id, nom, couleur, icone, categorie_vie, par_defaut, plages, ordre, supprime, cree_a, maj_a)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `);
  for (const h of HORAIRES_NOMMES_DEFAUT) {
    ins.run(
      h.id,
      h.nom,
      h.couleur,
      h.icone,
      h.categorieVie,
      h.parDefaut ? 1 : 0,
      JSON.stringify(h.plages),
      h.ordre,
      maintenant,
      maintenant,
    );
  }
}

function ligneVersHoraire(r) {
  const plages = normaliserPlages(lireJSON(r.plages, {}));
  return {
    id: r.id,
    nom: r.nom,
    couleur: r.couleur || "#2F5D8A",
    icone: r.icone || "briefcase",
    categorieVie: r.categorie_vie || "travail",
    parDefaut: Boolean(r.par_defaut),
    ordre: r.ordre || 0,
    plages,
    plagesFr: plagesEnFrancais(plages),
  };
}

export function listerHorairesNommes() {
  const d = db();
  semerSiVide(d);
  const lignes = d
    .prepare("SELECT * FROM horaires_nommes WHERE supprime = 0 ORDER BY ordre, cree_a")
    .all();
  const liste = lignes.map(ligneVersHoraire);
  if (liste.length && !liste.some((h) => h.parDefaut)) liste[0].parDefaut = true;
  return liste;
}

export function horaireParDefaut(liste = listerHorairesNommes()) {
  return liste.find((h) => h.parDefaut) || liste[0] || HORAIRES_NOMMES_DEFAUT[0];
}

/**
 * Résout un identifiant ou un nom d'horaire (insensible à la casse/accents)
 * vers l'identifiant canonique stocké, ou null s'il ne correspond à aucun.
 */
export function resoudreIdHoraire(valeur, liste = listerHorairesNommes()) {
  if (!valeur || typeof valeur !== "string") return null;
  const v = valeur.trim();
  if (!v) return null;
  const exact = liste.find((h) => h.id === v);
  if (exact) return exact.id;
  const slug = slugHoraire(v);
  const parNom = liste.find((h) => slugHoraire(h.nom) === slug || slugHoraire(h.id) === slug || h.categorieVie === slug);
  return parNom ? parNom.id : null;
}

/**
 * Construit `{ horaires, horairesNommes }` prêt à être passé à `cadence-moteur`.
 */
export function pourMoteur(liste = listerHorairesNommes()) {
  const def = horaireParDefaut(liste);
  const horairesNommes = {};
  for (const h of liste) {
    horairesNommes[h.id] = h.plages;
  }
  return {
    horaires: def?.plages || HORAIRES_NOMMES_DEFAUT[0].plages,
    horairesNommes,
    defautId: def?.id || "travail",
  };
}

/**
 * Met à jour ou remplace la collection des horaires nommés.
 * Accepte `{ horaires: [...] }`, `{ horairesNommes: [...] }`, un tableau direct,
 * ou une map `{ travail: { monday: [...] }, ... }`.
 */
export function enregistrerHorairesNommes(entree) {
  const d = db();
  semerSiVide(d);
  const actuels = new Map(listerHorairesNommes().map((h) => [h.id, h]));

  let items = null;
  if (Array.isArray(entree)) items = entree;
  else if (Array.isArray(entree?.horairesNommes)) items = entree.horairesNommes;
  else if (Array.isArray(entree?.horaires)) items = entree.horaires;
  else if (entree?.horairesNommes && typeof entree.horairesNommes === "object") {
    items = Object.entries(entree.horairesNommes).map(([id, v]) =>
      v && typeof v === "object" && ("plages" in v || "nom" in v) ? { id, ...v } : { id, nom: id, plages: v },
    );
  } else if (entree?.horaires && typeof entree.horaires === "object") {
    const cles = Object.keys(entree.horaires);
    const estPlagesDirectes = cles.some((k) => ALIAS_JOURS[k.toLowerCase()]);
    if (estPlagesDirectes) {
      const def = horaireParDefaut([...actuels.values()]);
      items = [{ ...def, plages: entree.horaires, parDefaut: true }];
    } else {
      items = Object.entries(entree.horaires).map(([id, v]) =>
        v && typeof v === "object" && ("plages" in v || "nom" in v) ? { id, ...v } : { id, nom: id, plages: v },
      );
    }
  } else if (entree && typeof entree === "object" && ("id" in entree || "nom" in entree)) {
    items = [entree];
  }

  if (!items || !items.length) {
    throw Object.assign(new Error("Horaires attendus (liste ou objet d'horaires nommés)."), { statut: 400 });
  }

  const maintenant = Date.now();
  const remplacerTout = Boolean(entree?.remplacer === true);

  transaction(() => {
    if (remplacerTout) {
      d.prepare("UPDATE horaires_nommes SET supprime = 1, maj_a = ?").run(maintenant);
    }
    let defautPose = false;
    items.slice(0, 20).forEach((brut, idx) => {
      if (!brut || typeof brut !== "object") return;
      const nom = String(brut.nom || brut.id || `Horaire ${idx + 1}`).replace(/\s+/g, " ").trim().slice(0, 80);
      const id = slugHoraire(brut.id || nom) || `horaire-${idx + 1}`;
      const existant = actuels.get(id);
      const categorie = CATEGORIES_VIE.includes(brut.categorieVie) ? brut.categorieVie : existant?.categorieVie || "travail";
      const couleur = typeof brut.couleur === "string" && /^#[0-9a-fA-F]{3,8}$/.test(brut.couleur.trim())
        ? brut.couleur.trim()
        : existant?.couleur || "#2F5D8A";
      const icone = typeof brut.icone === "string" && brut.icone.trim()
        ? brut.icone.trim().slice(0, 40)
        : existant?.icone || "briefcase";
      const plages = brut.plages ? normaliserPlages(brut.plages) : existant?.plages || HORAIRES_NOMMES_DEFAUT[0].plages;
      const parDefaut = brut.parDefaut === true || (!defautPose && id === "travail" && existant?.parDefaut);
      if (parDefaut) defautPose = true;
      const ordre = Number.isInteger(brut.ordre) ? brut.ordre : existant?.ordre ?? idx;

      d.prepare(`
        INSERT INTO horaires_nommes
          (id, nom, couleur, icone, categorie_vie, par_defaut, plages, ordre, supprime, cree_a, maj_a)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          nom = excluded.nom,
          couleur = excluded.couleur,
          icone = excluded.icone,
          categorie_vie = excluded.categorie_vie,
          par_defaut = excluded.par_defaut,
          plages = excluded.plages,
          ordre = excluded.ordre,
          supprime = 0,
          maj_a = excluded.maj_a
      `).run(id, nom, couleur, icone, categorie, parDefaut ? 1 : 0, JSON.stringify(plages), ordre, maintenant, maintenant);
    });

    if (defautPose) {
      const idsDefaut = items.filter((x) => x?.parDefaut === true).map((x) => slugHoraire(x.id || x.nom));
      if (idsDefaut.length) {
        const garde = idsDefaut[0];
        d.prepare("UPDATE horaires_nommes SET par_defaut = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE supprime = 0").run(garde);
      }
    }
    const verif = d.prepare("SELECT id FROM horaires_nommes WHERE supprime = 0 AND par_defaut = 1 LIMIT 1").get();
    if (!verif) {
      const premier = d.prepare("SELECT id FROM horaires_nommes WHERE supprime = 0 ORDER BY ordre, cree_a LIMIT 1").get();
      if (premier) d.prepare("UPDATE horaires_nommes SET par_defaut = 1 WHERE id = ?").run(premier.id);
    }
  });

  return listerHorairesNommes();
}
