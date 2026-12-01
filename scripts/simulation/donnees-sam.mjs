// Données initiales 100 % fictives pour les simulations empiriques de « Sam ».
// Aucun prénom réel, aucune adresse réelle, aucun projet privé.
// PRNG déterministe (mulberry32) pour que deux exécutions avec la même graine
// produisent exactement le même jeu de données.

const MIN = 60_000;
const H = 60 * MIN;
const JOUR = 24 * H;

export function creerPrng(graine = 42) {
  let a = graine >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DOMAINES_SAM = [
  { id: "saas", nom: "SaaS Atelier", horaire: "Travail / Deep Work", categorieVie: "travail", couleur: "#2F5D8A" },
  { id: "studio", nom: "EP Studio", horaire: "Musique & Studio", categorieVie: "musique", couleur: "#7B4B94" },
  { id: "coupe", nom: "Coupé Vintage", horaire: "Perso & Quotidien", categorieVie: "perso", couleur: "#B4652A" },
  { id: "proches", nom: "Proches & Bonheur", horaire: "Investissements de bonheur", categorieVie: "bonheur", couleur: "#2E7D5B" },
];

export const HORAIRES_NOMMES_SAM = [
  {
    id: "travail",
    nom: "Travail / Deep Work",
    categorieVie: "travail",
    couleur: "#2F5D8A",
    plages: {
      lundi: [{ debut: "08:30", fin: "12:30" }, { debut: "14:00", fin: "18:00" }],
      mardi: [{ debut: "08:30", fin: "12:30" }, { debut: "14:00", fin: "18:00" }],
      mercredi: [{ debut: "08:30", fin: "12:30" }, { debut: "14:00", fin: "17:30" }],
      jeudi: [{ debut: "08:30", fin: "12:30" }, { debut: "14:00", fin: "18:00" }],
      vendredi: [{ debut: "08:30", fin: "12:30" }, { debut: "14:00", fin: "17:00" }],
    },
  },
  {
    id: "terrain",
    nom: "Terrain & Appels",
    categorieVie: "terrain",
    couleur: "#1D7A85",
    plages: {
      lundi: [{ debut: "10:00", fin: "12:00" }, { debut: "14:00", fin: "17:30" }],
      mardi: [{ debut: "10:00", fin: "12:00" }, { debut: "14:00", fin: "17:30" }],
      mercredi: [{ debut: "10:00", fin: "12:00" }, { debut: "14:00", fin: "17:00" }],
      jeudi: [{ debut: "10:00", fin: "12:00" }, { debut: "14:00", fin: "17:30" }],
      vendredi: [{ debut: "10:00", fin: "12:00" }, { debut: "14:00", fin: "16:30" }],
    },
  },
  {
    id: "musique",
    nom: "Musique & Studio",
    categorieVie: "musique",
    couleur: "#7B4B94",
    plages: {
      mardi: [{ debut: "18:30", fin: "21:00" }],
      jeudi: [{ debut: "18:30", fin: "21:00" }],
      samedi: [{ debut: "10:00", fin: "13:30" }],
      dimanche: [{ debut: "14:00", fin: "17:30" }],
    },
  },
  {
    id: "perso",
    nom: "Perso & Quotidien",
    categorieVie: "perso",
    couleur: "#B4652A",
    plages: {
      lundi: [{ debut: "18:00", fin: "19:30" }],
      mercredi: [{ debut: "17:30", fin: "19:30" }],
      samedi: [{ debut: "09:00", fin: "12:00" }, { debut: "14:00", fin: "18:00" }],
    },
  },
  {
    id: "bonheur",
    nom: "Investissements de bonheur",
    categorieVie: "bonheur",
    couleur: "#2E7D5B",
    plages: {
      mercredi: [{ debut: "19:30", fin: "23:00" }],
      vendredi: [{ debut: "19:00", fin: "23:30" }],
      samedi: [{ debut: "18:30", fin: "23:30" }],
      dimanche: [{ debut: "11:00", fin: "14:00" }],
    },
  },
];

export function memoireInitialeSam() {
  return `# Modèle de Sam

## Identité & contexte
- [déclaré] Sam dirige SaaS Atelier (logiciel B2B pour artisans et boutiques de quartier).
- [déclaré] Quatre piliers importants : SaaS Atelier, EP Studio (musique), Coupé Vintage (restauration auto), et ses proches (Léa, Hugo, Maya).

## Objectifs
- [déclaré] Doubler les clients actifs de SaaS Atelier cette année sans sacrifier la musique ni les soirées avec ses proches.
- [déclaré] Sortir son EP 4 titres avant le printemps (sessions studio sanctuarisées).
- [déclaré] Finir le montage mécanique du Coupé Vintage pour libérer sa charge mentale.

## Préférences
- [déclaré] Aime travailler fort mais déteste la dispersion (> 3 projets actifs en parallèle).
- [déclaré] Ne jamais transformer une course ou une idée nocturne en tâche de 30 min dans l'agenda.
- [observé] Quand l'énergie chute plusieurs jours de suite, une soirée protégée avec Léa et Hugo recharge mieux qu'une soirée de rattrapage.

## Personnes
- [déclaré] Léa (compagne) — soirées du mercredi et vendredi à préserver.
- [déclaré] Hugo (meilleur ami) — sorties week-end et entraide mécanique.
- [déclaré] Maya (ingénieure son) — sessions mixage EP Studio.
`;
}

const MODELES_TACHES = {
  saas: [
    "Corriger l'export TVA sur SaaS Atelier",
    "Préparer la démo pour la boulangerie Martin",
    "Relancer le devis de la boutique de bougies",
    "Auditer le temps de chargement du tableau client",
    "Répondre au ticket urgent de l'atelier bois",
    "Mettre à jour les CGV abonnement mensuel",
    "Configurer l'envoi SMS de rappel RDV client",
    "Préparer le suivi MRR et annulations du mois",
    "Appeler trois prospects artisans du secteur nord",
    "Rédiger le guide de prise en main 5 minutes",
    "Vérifier les sauvegardes de la base de démo",
    "Nettoyer le backlog support niveau 1",
  ],
  studio: [
    "Session composition piste 2 (EP Studio)",
    "Éditer les prises voix avec Maya",
    "Préparer les stems basse et batterie",
    "Tester le pré-mix au casque de référence",
    "Écrire le pont du morceau d'ouverture",
    "Ranger les samples et presets synthé",
  ],
  coupe: [
    "Contrôler les joints de carburateur du Coupé Vintage",
    "Vérifier l'alignement du train avant au garage",
    "Nettoyer le faisceau électrique coffre",
    "Préparer la liste des vis inox manquantes",
    "Prendre rendez-vous contrôle technique après remontage",
  ],
  proches: [
    "Réserver le restaurant pour l'anniversaire de Léa",
    "Organiser le barbecue de samedi avec Hugo",
    "Choisir un week-end de pause à la montagne",
    "Appeler les parents pour dimanche midi",
  ],
};

/**
 * Génère `nombre` tâches réalistes (défaut 160) réparties sur les 4 domaines,
 * incluant :
 *  - une compta récurrente du lundi ;
 *  - des sessions studio sanctuarisées ;
 *  - une chaîne d'attente pièce voiture (`libreA` dans 5 jours + blocage) ;
 *  - des urgences clients avec échéances fermes ;
 *  - un fond de backlog à horizon 1 à 28 jours.
 */
export function genererTachesEntrepreneur(debutMs, { nombre = 160, graine = 42 } = {}) {
  const rnd = creerPrng(graine);
  const taches = [];
  const iso = (ms) => new Date(ms).toISOString();

  // 1. Tâches phares structurantes (toujours présentes en tête pour des assertions fiables)
  taches.push(
    {
      id: "sim-compta-lundi",
      name: "Compta hebdomadaire du lundi (rapprochement factures)",
      duration: 45,
      priority: "HIGH",
      dueDate: iso(debutMs + 3 * H),
      echeanceType: "ferme",
      project: { id: "proj-saas", name: "SaaS Atelier" },
      horaire: "Travail / Deep Work",
      recurrence: { freq: "WEEKLY", jour: "MO", heurePreferee: "09:00" },
      scheduledStart: iso(debutMs + 15 * MIN),
      scheduledEnd: iso(debutMs + 60 * MIN),
    },
    {
      id: "sim-urgence-client",
      name: "Corriger bug facturation client prioritaire (SaaS Atelier)",
      duration: 60,
      priority: "ASAP",
      dueDate: iso(debutMs + 7 * H),
      echeanceType: "ferme",
      project: { id: "proj-saas", name: "SaaS Atelier" },
      horaire: "Travail / Deep Work",
      scheduledStart: iso(debutMs + 75 * MIN),
      scheduledEnd: iso(debutMs + 135 * MIN),
    },
    {
      id: "sim-studio-sanctuarise",
      name: "Session studio musique — mix piste 1 (sanctuarisée)",
      duration: 120,
      priority: "HIGH",
      dueDate: iso(debutMs + 1 * JOUR + 13 * H),
      echeanceType: "ferme",
      epingle: true,
      project: { id: "proj-studio", name: "EP Studio" },
      horaire: "Musique & Studio",
      scheduledStart: iso(debutMs + 1 * JOUR + 9.5 * H),
      scheduledEnd: iso(debutMs + 1 * JOUR + 11.5 * H),
    },
    {
      id: "sim-coupe-commande",
      name: "Attente livraison pièce embrayage Coupé Vintage",
      duration: 20,
      priority: "MEDIUM",
      dueDate: iso(debutMs + 6 * JOUR),
      echeanceType: "souple",
      pasAvant: iso(debutMs + 5 * JOUR),
      libreA: iso(debutMs + 5 * JOUR),
      project: { id: "proj-coupe", name: "Coupé Vintage" },
      horaire: "Perso & Quotidien",
    },
    {
      id: "sim-coupe-montage",
      name: "Monter l'embrayage neuf sur le Coupé Vintage",
      duration: 120,
      priority: "MEDIUM",
      dueDate: iso(debutMs + 9 * JOUR),
      echeanceType: "souple",
      bloqueePar: ["sim-coupe-commande"],
      project: { id: "proj-coupe", name: "Coupé Vintage" },
      horaire: "Perso & Quotidien",
    },
    {
      id: "sim-coupe-carrosserie",
      name: "Déposer le Coupé Vintage chez le carrossier",
      duration: 45,
      priority: "LOW",
      dueDate: iso(debutMs + 14 * JOUR),
      echeanceType: "souple",
      bloqueePar: ["sim-coupe-montage"],
      project: { id: "proj-coupe", name: "Coupé Vintage" },
      horaire: "Perso & Quotidien",
    },
    {
      id: "sim-soiree-lea",
      name: "Préparer la soirée avec Léa et Hugo",
      duration: 30,
      priority: "HIGH",
      dueDate: iso(debutMs + 2 * JOUR + 10 * H),
      echeanceType: "ferme",
      project: { id: "proj-proches", name: "Proches & Bonheur" },
      horaire: "Investissements de bonheur",
      scheduledStart: iso(debutMs + 2 * JOUR + 9 * H),
      scheduledEnd: iso(debutMs + 2 * JOUR + 9.5 * H),
    },
  );

  // 2. Compléter jusqu'à `nombre` tâches (150+ par défaut) réparties de façon réaliste
  const poidsDomaines = ["saas", "saas", "saas", "studio", "coupe", "proches"];
  const durees = [15, 20, 30, 45, 60, 90, 120];
  const priorites = ["ASAP", "HIGH", "HIGH", "MEDIUM", "MEDIUM", "MEDIUM", "LOW"];

  let curseurJour = 0;
  let curseurMinuteJour = 150;
  while (taches.length < nombre) {
    const idx = taches.length + 1;
    const domId = poidsDomaines[Math.floor(rnd() * poidsDomaines.length)];
    const dom = DOMAINES_SAM.find((d) => d.id === domId);
    const pool = MODELES_TACHES[domId];
    const baseNom = pool[Math.floor(rnd() * pool.length)];
    const duree = durees[Math.floor(rnd() * durees.length)];
    const priorite = priorites[Math.floor(rnd() * priorites.length)];
    const horizonJours = Math.floor(rnd() * 24) + 1;
    const ferme = priorite === "ASAP" || (priorite === "HIGH" && rnd() < 0.35);

    // On place les 35 premières tâches sur les 5 premiers jours pour simuler un vrai planning dense
    let scheduledStart = null;
    let scheduledEnd = null;
    if (taches.length < 40) {
      const debutCreneau = debutMs + curseurJour * JOUR + curseurMinuteJour * MIN;
      scheduledStart = iso(debutCreneau);
      scheduledEnd = iso(debutCreneau + duree * MIN);
      curseurMinuteJour += duree + 15;
      if (curseurMinuteJour > 510) {
        curseurJour++;
        curseurMinuteJour = 30;
      }
    }

    taches.push({
      id: `sim-t-${idx}`,
      name: `${baseNom} (#${idx})`,
      duration: duree,
      priority: priorite,
      dueDate: iso(debutMs + horizonJours * JOUR + 9 * H),
      echeanceType: ferme ? "ferme" : rnd() < 0.75 ? "souple" : "aucune",
      project: { id: `proj-${dom.id}`, name: dom.nom },
      horaire: dom.horaire,
      ...(scheduledStart ? { scheduledStart, scheduledEnd } : {}),
    });
  }

  return taches;
}

/** Rendez-vous fixes de la semaine de référence (soirées proches et studio protégés). */
export function genererEvenementsSemaine(debutMs) {
  const iso = (ms) => new Date(ms).toISOString();
  return [
    {
      id: "ev-demo-lundi",
      summary: "Démo SaaS Atelier — Boutique de bougies",
      start: iso(debutMs + 2 * H),
      end: iso(debutMs + 3 * H),
      location: "Visio",
      attendees: [{ email: "client@exemple.test" }],
    },
    {
      id: "ev-studio-mardi",
      summary: "Session EP Studio avec Maya (sanctuarisée)",
      start: iso(debutMs + 1 * JOUR + 9.5 * H),
      end: iso(debutMs + 1 * JOUR + 12 * H),
      location: "Home Studio",
      attendees: [{ email: "maya@exemple.test" }],
    },
    {
      id: "ev-soiree-mercredi",
      summary: "Dîner soirée avec Léa & Hugo",
      start: iso(debutMs + 2 * JOUR + 10.5 * H),
      end: iso(debutMs + 2 * JOUR + 13.5 * H),
      location: "Bistrot du Port",
      attendees: [{ email: "lea@exemple.test" }, { email: "hugo@exemple.test" }],
    },
    {
      id: "ev-soiree-vendredi",
      summary: "Soirée amis protégée",
      start: iso(debutMs + 4 * JOUR + 10.5 * H),
      end: iso(debutMs + 4 * JOUR + 14 * H),
      attendees: [{ email: "hugo@exemple.test" }],
    },
  ];
}

/**
 * 30 captures vocales brutes pour `scenario-chaos-surcharge.mjs` :
 *  - 6 listes de courses multi-articles (doivent finir en `liste`, 0 tâche)
 *  - 15 idées de business à 1h du matin (doivent finir dans Incubateur/note, 0 tâche agenda)
 *  - 5 rappels flous (doivent finir en `rappel`)
 *  - 4 tâches sans durée (doivent finir en `tache` sans planter)
 */
export function genererCapturesChaos() {
  const courses = [
    "tomates, lait, œufs",
    "acheter pain complet, beurre et café",
    "il manque pâtes, riz, poulet et fromage",
    "courses : pommes, bananes, yaourts, salade",
    "prendre lessive, savon et eau pétillante",
    "farine, sucre, huile d'olive, avocats",
  ].map((texte, i) => ({ id: `cap-course-${i + 1}`, texte, attendu: "liste", heureNuit: false }));

  const idees = [
    "Idée : lancer une newsletter hebdo pour les artisans locaux",
    "Et si on créait un micro-SaaS de devis vocaux pour plombiers",
    "Idée business : vendre des templates de sites pour boulangeries",
    "On pourrait monter un podcast d'interviews de fondateurs indépendants",
    "Concept : une app qui résume les factures fournisseurs en photo",
    "Idée : créer une formation en ligne sur le closing terrain",
    "Et si on lançait une chaîne YouTube coulisses du home studio",
    "Idée side project : annuaire de garages passionnés par région",
    "Concept business : coffret de presets synthé à monétiser",
    "Un jour monter un club privé d'entrepreneurs de la ville",
    "Idée : outil de relance avis Google automatique pour commerçants",
    "Et si on créait une newsletter musique indépendante mensuelle",
    "Idée business : pack site vitrine + prise de RDV en 48h",
    "Concept : monétiser des stems instrumentaux pour créateurs vidéo",
    "Idée : lancer une app de suivi entretien voitures anciennes",
  ].map((texte, i) => ({ id: `cap-idee-${i + 1}`, texte, attendu: "incubateur", heureNuit: true }));

  const rappels = [
    "Rappelle-moi d'appeler le comptable un de ces quatre",
    "Penser au cadeau d'anniversaire de Hugo la semaine prochaine",
    "Ne pas oublier de sortir les poubelles ce soir",
    "Rappelle-moi de vérifier l'assurance du Coupé Vintage",
    "Penser à renouveler la carte de parking avant fin de mois",
  ].map((texte, i) => ({ id: `cap-rappel-${i + 1}`, texte, attendu: "rappel", heureNuit: false }));

  const tachesSansDuree = [
    "Préparer la démo SaaS Atelier pour la boulangerie",
    "Réécrire la page tarifs avec les trois paliers",
    "Exporter la version instrumentale du titre deux",
    "Nettoyer les anciens tickets fermés du support",
  ].map((texte, i) => ({ id: `cap-tache-${i + 1}`, texte, attendu: "tache", heureNuit: false }));

  return [...courses, ...idees, ...rappels, ...tachesSansDuree];
}
