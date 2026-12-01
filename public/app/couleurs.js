// Couleurs fonctionnelles de Rémy :
// 1. Couleurs de projet (FNV-1a identique à l'iPhone `Palette.projet` dans Design.swift).
// 2. Couleurs fonctionnelles par domaine de vie / horaire nommé (`categorieVie`) :
//    Travail / Deep Work, Terrain & Appels, Musique & Studio, Perso & Quotidien,
//    Investissements de bonheur — strictement distinctes du signal d'urgence/risque.
// 3. Signal d'état du plan (`tient`, `juste`, `casse`) par forme + libellé + teinte sémantique.

const TEINTES = [
  ["#356282", "#82B0D4"],
  ["#754A8E", "#C296D8"],
  ["#B85A38", "#EC9A7A"],
  ["#467D53", "#8CC698"],
  ["#9E7222", "#E2B866"],
  ["#52717B", "#98B8C2"],
];

/** Domaines de vie (horaires nommés par défaut de cadence-moteur / Rémy). */
export const DOMAINES_VIE = Object.freeze({
  travail: Object.freeze({
    id: "travail",
    libelle: "Travail / Deep Work",
    court: "Deep Work",
    icone: "cerveau",
    clair: "#2B5B84",
    sombre: "#78AEDB",
    fondClair: "rgba(43, 91, 132, 0.10)",
    fondSombre: "rgba(120, 174, 219, 0.14)",
  }),
  terrain: Object.freeze({
    id: "terrain",
    libelle: "Terrain & Appels",
    court: "Terrain",
    icone: "telephone",
    clair: "#B46228",
    sombre: "#EA9D64",
    fondClair: "rgba(180, 98, 40, 0.11)",
    fondSombre: "rgba(234, 157, 100, 0.15)",
  }),
  musique: Object.freeze({
    id: "musique",
    libelle: "Musique & Studio",
    court: "Musique",
    icone: "musique",
    clair: "#7B468C",
    sombre: "#C994DA",
    fondClair: "rgba(123, 70, 140, 0.10)",
    fondSombre: "rgba(201, 148, 218, 0.15)",
  }),
  perso: Object.freeze({
    id: "perso",
    libelle: "Perso & Quotidien",
    court: "Perso",
    icone: "soleil",
    clair: "#3B7A57",
    sombre: "#82C59E",
    fondClair: "rgba(59, 122, 87, 0.10)",
    fondSombre: "rgba(130, 197, 158, 0.14)",
  }),
  bonheur: Object.freeze({
    id: "bonheur",
    libelle: "Investissements de bonheur",
    court: "Bonheur",
    icone: "bonheur",
    clair: "#9B6F1B",
    sombre: "#E5BE64",
    fondClair: "rgba(155, 111, 27, 0.12)",
    fondSombre: "rgba(229, 190, 100, 0.16)",
  }),
});

/** L'index de teinte (0 à 5) d'un nom de projet, ou -1 sans nom. */
export function indexProjet(nom) {
  if (!nom) return -1;
  let h = 2166136261;
  for (const o of new TextEncoder().encode(String(nom).toLowerCase())) h = Math.imul(h ^ o, 16777619) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return h % TEINTES.length;
}

export const estModeSombre = () => {
  if (typeof document === "undefined") return false;
  const t = document.documentElement.dataset.theme;
  if (t === "dark") return true;
  if (t === "light") return false;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
};

/** La couleur CSS d'un projet (thème courant) ; l'encre 3 sans projet. */
export function couleurProjet(nom) {
  const i = indexProjet(nom);
  if (i < 0) return "var(--encre-3)";
  return TEINTES[i][estModeSombre() ? 1 : 0];
}

/** Reconnaît le domaine de vie à partir d'un identifiant d'horaire, categorieVie ou nom de projet. */
export function cleDomaine(entree) {
  if (!entree) return null;
  const brut = typeof entree === "string"
    ? entree
    : entree.categorieVie || entree.horaire || entree.domaine || entree.nom || entree.projet || "";
  const s = String(brut).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (!s) return null;
  if (/(musique|studio|daw|mix|ep\b|master|son\b|album)/.test(s)) return "musique";
  if (/(bonheur|amis|amie|soiree|sortie|voyage|simrig|loisir|sport|famille|potes|resto|week)/.test(s)) return "bonheur";
  if (/(terrain|appel|prospect|client|vente|closing|rdv commercial|relance)/.test(s)) return "terrain";
  if (/(perso|quotidien|maison|courses|sante|admin|compta|voiture|coupe|garage)/.test(s)) return "perso";
  if (/(travail|deep|code|dev|saas|atelier|produit|b2b|strategie)/.test(s)) return "travail";
  return null;
}

/** Métadonnées et couleurs actives du domaine de vie, ou null. */
export function infoDomaine(entree) {
  if (entree && typeof entree === "object" && entree.couleur && (entree.nom || entree.libelle)) {
    const cle = cleDomaine(entree) || "travail";
    const base = DOMAINES_VIE[cle] || DOMAINES_VIE.travail;
    return {
      ...base,
      libelle: entree.nom || entree.libelle,
      court: entree.court || entree.nom || base.court,
      couleur: entree.couleur,
      fond: `color-mix(in srgb, ${entree.couleur} 14%, transparent)`,
    };
  }
  const cle = cleDomaine(entree);
  if (!cle || !DOMAINES_VIE[cle]) return null;
  const d = DOMAINES_VIE[cle];
  const dark = estModeSombre();
  return {
    ...d,
    couleur: dark ? d.sombre : d.clair,
    fond: dark ? d.fondSombre : d.fondClair,
  };
}

/** Couleur principale d'une tâche/bloc : domaine d'horaire si connu, sinon projet. */
export function couleurBloc(item) {
  if (!item) return "var(--encre-3)";
  if (item.couleurHoraire) return item.couleurHoraire;
  const dom = infoDomaine(item.horaireObjet || item.categorieVie || item.horaire);
  if (dom) return dom.couleur;
  const domProjet = infoDomaine(item.projet);
  if (domProjet) return domProjet.couleur;
  return couleurProjet(typeof item.projet === "object" ? item.projet?.name || item.projet?.nom : item.projet);
}

/** Libellé et icône d'état du plan (`tient` | `juste` | `casse`), distinct de la couleur de domaine. */
export function metaEtatPlan(etatPlan, margeMin = null) {
  if (etatPlan === "casse") {
    return {
      etat: "casse",
      icone: "alerte",
      libelle: "Casse l'échéance",
      court: "Casse",
      detail: margeMin != null && margeMin < 0 ? `Manque ${Math.abs(Math.round(margeMin))} min` : "Ne tient plus dans les créneaux",
    };
  }
  if (etatPlan === "juste") {
    return {
      etat: "juste",
      icone: "sablier",
      libelle: margeMin != null ? `Juste · ${Math.max(0, Math.round(margeMin))} min de marge` : "Juste",
      court: margeMin != null ? `Juste (${Math.max(0, Math.round(margeMin))}m)` : "Juste",
      detail: "Peu de marge avant l'échéance",
    };
  }
  if (etatPlan === "tient") {
    return {
      etat: "tient",
      icone: "coche",
      libelle: margeMin != null && margeMin > 0 ? `Tient · +${Math.round(margeMin)} min de marge` : "Tient",
      court: "Tient",
      detail: "Rentré dans les horaires sans conflit",
    };
  }
  return null;
}
