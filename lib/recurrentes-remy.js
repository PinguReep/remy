// Récurrences natives de Rémy (recurrences-v1) :
//   - Sous-ensemble RRULE écrit à la main (`FREQ=DAILY|WEEKLY|MONTHLY`, `INTERVAL`,
//     `BYDAY`, `BYMONTHDAY`, `UNTIL`, `COUNT`), indépendant du fuseau système ;
//   - Matérialisation idempotente des tâches récurrentes dans `taches` sur l'horizon
//     (rattrapage si ratée sauf quotidienne pure : ratée lundi ⇒ passe mardi, puis
//     revient le lundi suivant, une seule fois même après 10 recalculs) ;
//   - Déroulement à l'heure murale IANA (`tz`) des événements récurrents de l'agenda
//     (un RDV à 09:00 Europe/Paris le 24 oct. et le 31 oct. reste à 09:00 locales
//     avant et après le changement d'heure, même avec TZ=UTC ou TZ=Asia/Tokyo).

import crypto from "node:crypto";
import { datesDe } from "cadence-moteur";
import { db, transaction, lireJSON } from "./db.js";
import { TZ } from "./activite.js";

const MIN = 60_000;
const JOUR_MS = 86_400_000;

const BYDAY_VERS_JOUR = {
  MO: "monday",
  TU: "tuesday",
  WE: "wednesday",
  TH: "thursday",
  FR: "friday",
  SA: "saturday",
  SU: "sunday",
};

const JOUR_VERS_BYDAY = Object.fromEntries(Object.entries(BYDAY_VERS_JOUR).map(([k, v]) => [v, k]));

// --- Utilitaires de dates / heures murales IANA sans dépendance au TZ machine ---

const fmtParts = new Map();
function formateur(tz) {
  const cle = tz || "Europe/Paris";
  if (!fmtParts.has(cle)) {
    fmtParts.set(
      cle,
      new Intl.DateTimeFormat("en-GB", {
        timeZone: cle,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    );
  }
  return fmtParts.get(cle);
}

export function partiesMurales(ms, tz = TZ) {
  let f;
  try {
    f = formateur(tz);
  } catch {
    f = formateur("Europe/Paris");
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) === 24 ? 0 : Number(p.hour);
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour,
    minute: Number(p.minute),
    second: Number(p.second || 0),
    jour: `${p.year}-${p.month}-${p.day}`,
  };
}

/**
 * Convertit une date `AAAA-MM-JJ` et une heure murale `(hour, minute)` dans le fuseau `tz`
 * en timestamp UTC (ms), en gérant exactement les changements d'heure d'été/hiver.
 */
export function instantMural(jourISO, hour = 0, minute = 0, tz = TZ) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(jourISO || "").trim());
  if (!m) return null;
  const [, y, mo, d] = m.map(Number);
  const cibleUTC = Date.UTC(y, mo - 1, d, hour, minute, 0, 0);
  let ts = cibleUTC;
  for (let k = 0; k < 3; k++) {
    const vu = partiesMurales(ts, tz);
    const vuUTC = Date.UTC(vu.year, vu.month - 1, vu.day, vu.hour, vu.minute, 0, 0);
    const diff = cibleUTC - vuUTC;
    if (diff === 0) break;
    ts += diff;
  }
  return ts;
}

export function ajouterJoursISO(jourISO, deltaJours) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(jourISO || "").trim());
  if (!m) return jourISO;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaJours, 12, 0, 0));
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

export function jourLocalDe(ms, tz = TZ) {
  return partiesMurales(ms, tz).jour;
}

// --- Parseur RRULE strict -------------------------------------------------------

function lireUntil(val, tz = TZ) {
  const s = String(val || "").trim();
  const mBasicUTC = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(s);
  if (mBasicUTC) {
    const [, y, mo, d, h, mi, sec] = mBasicUTC;
    const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec);
    return { ms, jour: jourLocalDe(ms, tz) };
  }
  const mBasicJour = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?$/.exec(s);
  if (mBasicJour) {
    const [, y, mo, d, h, mi] = mBasicJour;
    const jour = `${y}-${mo}-${d}`;
    const ms = instantMural(jour, h ? +h : 23, mi ? +mi : 59, tz);
    return { ms, jour };
  }
  const mIso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (mIso) {
    const jour = mIso[1];
    const parsed = Date.parse(s);
    const ms = Number.isFinite(parsed) && s.length > 10 ? parsed : instantMural(jour, 23, 59, tz);
    return { ms, jour };
  }
  return null;
}

/**
 * Analyse une chaîne RRULE (`RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH`).
 * Retourne un descripteur normalisé ou `null` si la règle sort du sous-ensemble géré.
 */
export function parserRrule(rruleBrute, tz = TZ) {
  if (rruleBrute && typeof rruleBrute === "object") {
    const normObj = normaliserRruleObjet(rruleBrute);
    if (!normObj) return null;
    rruleBrute = normObj;
  }
  if (!rruleBrute || typeof rruleBrute !== "string") return null;
  let texte = rruleBrute.trim();
  if (/^RRULE:/i.test(texte)) texte = texte.slice(6).trim();
  if (!texte) return null;

  const paires = {};
  for (const bout of texte.split(";")) {
    const b = bout.trim();
    if (!b) continue;
    const eq = b.indexOf("=");
    if (eq <= 0) return null;
    const k = b.slice(0, eq).toUpperCase().trim();
    const v = b.slice(eq + 1).trim();
    paires[k] = v;
  }

  const freq = String(paires.FREQ || "").toUpperCase();
  if (!["DAILY", "WEEKLY", "MONTHLY"].includes(freq)) return null;

  // Rejeter explicitement les clés complexes hors sous-ensemble (ex. BYHOUR, BYSETPOS multi, FREQ=YEARLY)
  const CLES_PERMISES = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "UNTIL", "COUNT", "WKST"]);
  for (const k of Object.keys(paires)) {
    if (!CLES_PERMISES.has(k)) return null;
  }

  const interval = paires.INTERVAL !== undefined ? Number(paires.INTERVAL) : 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 366) return null;

  let byday = null;
  let rangMois = null;
  if (paires.BYDAY) {
    const codes = paires.BYDAY.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
    if (!codes.length) return null;
    byday = [];
    for (const c of codes) {
      const m = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(c);
      if (!m) return null;
      if (m[1] !== undefined) {
        if (freq !== "MONTHLY" || codes.length > 1) return null;
        rangMois = Number(m[1]);
        if (!rangMois || Math.abs(rangMois) > 5) return null;
      }
      byday.push(BYDAY_VERS_JOUR[m[2]]);
    }
  }

  let jourMois = null;
  if (paires.BYMONTHDAY !== undefined) {
    if (freq !== "MONTHLY") return null;
    const jm = Number(paires.BYMONTHDAY);
    if (!Number.isInteger(jm) || jm === 0 || jm < -1 || jm > 31) return null;
    jourMois = jm;
  }

  let until = null;
  if (paires.UNTIL !== undefined) {
    until = lireUntil(paires.UNTIL, tz);
    if (!until) return null;
  }

  let count = null;
  if (paires.COUNT !== undefined) {
    count = Number(paires.COUNT);
    if (!Number.isInteger(count) || count < 1 || count > 5000) return null;
  }

  return {
    freq,
    interval,
    byday,
    rangMois,
    jourMois,
    bymonthday: jourMois !== null ? [jourMois] : null,
    until: until?.jour || null,
    untilJour: until?.jour || null,
    untilMs: until?.ms ?? null,
    count,
  };
}

/**
 * Convertit une RRULE analysée vers la `RegleRepetition` de `cadence-moteur/repetitions`.
 */
export function versRegleRepetition(parsed, { exdates = [], sautees = [] } = {}) {
  if (!parsed) return null;
  let regle;
  if (parsed.freq === "DAILY") {
    if (parsed.byday?.length) {
      regle = { frequence: "semaine", intervalle: 1, jours: parsed.byday };
    } else {
      regle = { frequence: "jour", intervalle: parsed.interval };
    }
  } else if (parsed.freq === "WEEKLY") {
    regle = {
      frequence: "semaine",
      intervalle: parsed.interval,
      ...(parsed.byday?.length ? { jours: parsed.byday } : {}),
    };
  } else if (parsed.freq === "MONTHLY") {
    regle = {
      frequence: "mois",
      intervalle: parsed.interval,
      ...(parsed.rangMois !== null && parsed.byday?.length
        ? { rangMois: parsed.rangMois, jours: [parsed.byday[0]] }
        : {}),
      ...(parsed.jourMois !== null ? { jourMois: parsed.jourMois } : {}),
    };
  } else {
    return null;
  }

  if (parsed.untilJour) regle.fin = parsed.untilJour;
  if (parsed.count !== null) regle.nbFois = parsed.count;
  if (Array.isArray(exdates) && exdates.length) regle.exdates = exdates;
  if (Array.isArray(sautees) && sautees.length) regle.sautees = sautees;
  return regle;
}

function normaliserRruleObjet(entree) {
  const f = String(entree.freq || entree.frequence || "").toUpperCase().trim();
  const mapFreq = {
    JOUR: "DAILY",
    DAILY: "DAILY",
    QUOTIDIEN: "DAILY",
    QUOTIDIENNE: "DAILY",
    SEMAINE: "WEEKLY",
    WEEKLY: "WEEKLY",
    HEBDO: "WEEKLY",
    HEBDOMADAIRE: "WEEKLY",
    MOIS: "MONTHLY",
    MONTHLY: "MONTHLY",
    MENSUEL: "MONTHLY",
    MENSUELLE: "MONTHLY",
  };
  const freq = mapFreq[f];
  if (!freq) return null;
  const bouts = [`FREQ=${freq}`];
  const interval = Number(entree.interval ?? entree.intervalle ?? 1);
  if (Number.isInteger(interval) && interval > 1) bouts.push(`INTERVAL=${interval}`);
  if (Array.isArray(entree.byday || entree.jours) && (entree.byday || entree.jours).length) {
    const codes = (entree.byday || entree.jours)
      .map((j) => {
        const u = String(j).toUpperCase().trim();
        if (BYDAY_VERS_JOUR[u]) return u;
        return JOUR_VERS_BYDAY[String(j).toLowerCase().trim()] || null;
      })
      .filter(Boolean);
    if (codes.length) bouts.push(`BYDAY=${codes.join(",")}`);
  }
  const jm = entree.jourMois ?? entree.bymonthday;
  if (jm !== undefined && freq === "MONTHLY") {
    bouts.push(`BYMONTHDAY=${Number(Array.isArray(jm) ? jm[0] : jm)}`);
  }
  if (entree.until || entree.fin) bouts.push(`UNTIL=${String(entree.until || entree.fin).replace(/-/g, "").slice(0, 8)}`);
  if (entree.count || entree.nbFois) bouts.push(`COUNT=${Number(entree.count || entree.nbFois)}`);
  return bouts.join(";");
}

/**
 * Construit une RRULE canonique à partir d'un objet souple (chat/UI) ou d'une chaîne RRULE.
 */
export function normaliserRruleEntree(entree, { jourDepart = null, tz = TZ } = {}) {
  if (typeof entree === "string") {
    const s = entree.trim();
    // Accepter les raccourcis français courants (« quotidienne », « hebdo », « lundi », etc.)
    const bas = s.toLowerCase();
    if (bas === "daily" || bas === "quotidien" || bas === "quotidienne" || bas === "tous les jours") {
      return "FREQ=DAILY;INTERVAL=1";
    }
    if (bas === "weekly" || bas === "hebdo" || bas === "hebdomadaire") {
      return "FREQ=WEEKLY;INTERVAL=1";
    }
    if (bas === "monthly" || bas === "mensuel" || bas === "mensuelle") {
      return "FREQ=MONTHLY;INTERVAL=1";
    }
    const p = parserRrule(s, tz);
    if (!p) return null;
    return s.replace(/^RRULE:/i, "").toUpperCase();
  }
  if (entree && typeof entree === "object") {
    const rrule = normaliserRruleObjet(entree);
    void jourDepart;
    return rrule && parserRrule(rrule, tz) ? rrule : null;
  }
  return null;
}

/**
 * Une récurrente est-elle purement quotidienne (pas de rattrapage le lendemain si ratée) ?
 */
export function estQuotidiennePure(parsed) {
  return Boolean(parsed && parsed.freq === "DAILY" && parsed.interval === 1 && (!parsed.byday || parsed.byday.length >= 7));
}

/**
 * Liste les jours d'occurrences (`AAAA-MM-JJ`) entre `duJour` et `auJour` inclus,
 * à partir de `departJour`.
 */
export function joursOccurrences(rrule, { departJour, duJour, auJour, exdates = [], sautees = [], tz = TZ }) {
  const parsed = typeof rrule === "string" ? parserRrule(rrule, tz) : rrule;
  if (!parsed) return [];
  const regle = versRegleRepetition(parsed, { exdates, sautees });
  if (!regle) return [];
  return datesDe(regle, duJour, auJour, departJour || duJour);
}

// --- CRUD table `recurrences` & matérialisation idempotente dans `taches` -------

export function listerRecurrences({ activesSeulement = true } = {}) {
  const d = db();
  return d
    .prepare(`SELECT * FROM recurrences WHERE supprimee = 0 ${activesSeulement ? "AND actif = 1" : ""} ORDER BY cree_a`)
    .all()
    .map((r) => ({
      id: r.id,
      titre: r.titre,
      note: r.note || null,
      dureeMin: r.duree_min,
      priorite: r.priorite || "MEDIUM",
      projet: r.projet || null,
      horaire: r.horaire || null,
      rrule: r.rrule,
      heurePreferee: r.heure_preferee || null,
      rattrapage: r.rattrapage || "auto",
      pasAvant: r.pas_avant || null,
      exceptions: lireJSON(r.exceptions, { sautees: [], surcharges: {} }),
      actif: Boolean(r.actif),
      creeA: r.cree_a,
      majA: r.maj_a,
    }));
}

export function creerRecurrence(donnees, opts = {}) {
  const maintenantFourni = opts?.maintenant !== undefined;
  const maintenant = opts?.maintenant ?? Date.now();
  const tz = opts?.tz ?? TZ;
  const titre = String(donnees?.titre || donnees?.nom || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!titre) throw Object.assign(new Error("Titre de récurrence manquant"), { statut: 400 });
  const aujourdhui = jourLocalDe(maintenant, tz);
  const candPasAvant = donnees?.pasAvant ?? donnees?.pas_avant ?? donnees?.depart_jour ?? donnees?.departJour;
  const pasAvant = typeof candPasAvant === "string" && /^\d{4}-\d{2}-\d{2}$/.test(candPasAvant)
    ? candPasAvant
    : aujourdhui;
  const rrule = normaliserRruleEntree(donnees?.rrule ?? donnees?.recurrence, { jourDepart: pasAvant, tz });
  if (!rrule) throw Object.assign(new Error("Règle de récurrence invalide (attendu : DAILY, WEEKLY ou MONTHLY)"), { statut: 400 });

  const id = donnees?.id && /^[A-Za-z0-9_.\-]{1,120}$/.test(String(donnees.id))
    ? String(donnees.id)
    : `rec-${crypto.randomUUID()}`;
  const dureeMin = Math.max(
    5,
    Math.min(1440, Math.round(Number(donnees?.dureeMin ?? donnees?.duree_min ?? donnees?.duree ?? 30) || 30)),
  );
  const priorite = ["ASAP", "HIGH", "MEDIUM", "LOW"].includes(String(donnees?.priorite || "").toUpperCase())
    ? String(donnees.priorite).toUpperCase()
    : "MEDIUM";
  const prefBrute = donnees?.heurePreferee ?? donnees?.heure_preferee;
  const heurePreferee = typeof prefBrute === "string" && /^\d{2}:\d{2}$/.test(prefBrute.trim())
    ? prefBrute.trim()
    : null;
  const rattrapage = ["auto", "aucun", "lendemain", "des-que-possible"].includes(donnees?.rattrapage)
    ? donnees.rattrapage
    : "auto";

  db().prepare(`
    INSERT INTO recurrences
      (id, titre, note, duree_min, priorite, projet, horaire, rrule, heure_preferee, rattrapage, pas_avant, exceptions, actif, cree_a, maj_a, supprimee)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0)
    ON CONFLICT(id) DO UPDATE SET
      titre = excluded.titre,
      note = excluded.note,
      duree_min = excluded.duree_min,
      priorite = excluded.priorite,
      projet = excluded.projet,
      horaire = excluded.horaire,
      rrule = excluded.rrule,
      heure_preferee = excluded.heure_preferee,
      rattrapage = excluded.rattrapage,
      pas_avant = excluded.pas_avant,
      actif = 1,
      supprimee = 0,
      maj_a = excluded.maj_a
  `).run(
    id,
    titre,
    donnees?.note ? String(donnees.note).slice(0, 2000) : null,
    dureeMin,
    priorite,
    donnees?.projet || null,
    donnees?.horaire || null,
    rrule,
    heurePreferee,
    rattrapage,
    pasAvant,
    JSON.stringify(donnees?.exceptions || { sautees: [], surcharges: {} }),
    maintenant,
    maintenant,
  );

  const maintenantInitial =
    !maintenantFourni && (donnees?.depart_jour || donnees?.departJour) && pasAvant < aujourdhui
      ? instantMural(pasAvant, 8, 0, tz)
      : maintenant;
  materialiserRecurrences({ maintenant: maintenantInitial, tz });
  return listerRecurrences({ activesSeulement: false }).find((r) => r.id === id);
}

export function supprimerRecurrence(id, { maintenant = Date.now() } = {}) {
  const d = db();
  transaction(() => {
    d.prepare("UPDATE recurrences SET supprimee = 1, actif = 0, maj_a = ? WHERE id = ?").run(maintenant, String(id));
    d.prepare("UPDATE taches SET supprimee = 1, maj_a = ? WHERE recurrence_id = ? AND etat = 'a_faire'").run(maintenant, String(id));
  });
}

/**
 * Matérialise de manière 100 % idempotente les occurrences dans `taches` sur l'horizon.
 * - Une occurrence (`<rec.id>~<AAAA-MM-JJ>`) déjà créée (ouverte, faite ou abandonnée)
 *   n'est JAMAIS recréée, même après 50 recalculs.
 * - Quotidienne pure (`rattrapage = aucun`) : les occurrences des jours passés non faites
 *   sont marquées `abandonnee` dès qu'aujourd'hui est arrivé, pour ne jamais s'empiler.
 * - Hebdomadaire / mensuelle (`rattrapage != aucun`) : une occurrence ratée (ex. lundi,
 *   et nous sommes mardi) reste `a_faire` → son `pas_avant` est passé, donc le moteur
 *   la place dès mardi matin, et celle du lundi suivant a son propre `pas_avant` lundi prochain !
 *   Si le lundi suivant arrive et qu'une occurrence encore plus ancienne traînait, seule la
 *   plus récente non faite avant ou à aujourd'hui reste ouverte.
 */
export function materialiserRecurrences({ maintenant = Date.now(), tz = TZ, horizonJours = 31 } = {}) {
  const d = db();
  const series = listerRecurrences({ activesSeulement: true });
  if (!series.length) return { creees: 0, abandonnees: 0 };

  const aujourdhui = jourLocalDe(maintenant, tz);
  const debutFenetre = ajouterJoursISO(aujourdhui, -14);
  const finFenetre = ajouterJoursISO(aujourdhui, Math.max(1, horizonJours));

  let creees = 0;
  let abandonnees = 0;

  transaction(() => {
    const stmtExiste = d.prepare("SELECT id, etat, supprimee FROM taches WHERE id = ? OR (recurrence_id = ? AND occurrence = ?)");
    const stmtInsert = d.prepare(`
      INSERT OR IGNORE INTO taches
        (id, titre, note, duree_min, rappel, echeance, echeance_type, pas_avant, priorite, projet, horaire, heure_preferee, recurrence_id, occurrence, etat, origine, cree_a, maj_a, supprimee)
      VALUES (?, ?, ?, ?, 0, ?, 'souple', ?, ?, ?, ?, ?, ?, ?, 'a_faire', 'remy', ?, ?, 0)
    `);

    for (const rec of series) {
      const parsed = parserRrule(rec.rrule, tz);
      if (!parsed) continue;
      const depart = rec.pasAvant || aujourdhui;
      const du = depart > debutFenetre ? depart : debutFenetre;
      if (du > finFenetre) continue;

      const sautees = Array.isArray(rec.exceptions?.sautees) ? rec.exceptions.sautees : [];
      const jours = joursOccurrences(parsed, { departJour: depart, duJour: du, auJour: finFenetre, sautees, tz });
      const sansRattrapage = rec.rattrapage === "aucun" || (rec.rattrapage === "auto" && estQuotidiennePure(parsed));

      for (const jour of jours) {
        // Ne pas créer dans le passé une occurrence quotidienne déjà échue
        if (sansRattrapage && jour < aujourdhui) continue;
        const occId = `${rec.id}~${jour}`;
        if (stmtExiste.get(occId, rec.id, jour)) continue;

        const surcharge = rec.exceptions?.surcharges?.[jour] || null;
        const dureeOcc = surcharge?.duree ? Number(surcharge.duree) : rec.dureeMin;
        // Échéance souple à la fin de la journée d'occurrence (20:00 locale, ou heure préférée + durée)
        let echeanceMs = instantMural(jour, 20, 0, tz);
        if (rec.heurePreferee) {
          const [hh, mm] = rec.heurePreferee.split(":").map(Number);
          const finPref = instantMural(jour, hh, mm, tz) + dureeOcc * MIN;
          if (Number.isFinite(finPref)) echeanceMs = Math.max(finPref, instantMural(jour, 18, 0, tz));
        }

        const res = stmtInsert.run(
          occId,
          rec.titre,
          rec.note,
          dureeOcc,
          echeanceMs,
          jour,
          rec.priorite,
          rec.projet,
          rec.horaire,
          rec.heurePreferee,
          rec.id,
          jour,
          maintenant,
          maintenant,
        );
        if (res.changes > 0) creees++;
      }

      // Politique sur les occurrences passées non faites
      const ouvertesPassees = d
        .prepare("SELECT id, occurrence FROM taches WHERE recurrence_id = ? AND supprimee = 0 AND etat = 'a_faire' AND occurrence < ? ORDER BY occurrence ASC")
        .all(rec.id, aujourdhui);

      if (sansRattrapage && ouvertesPassees.length) {
        for (const o of ouvertesPassees) {
          d.prepare("UPDATE taches SET etat = 'abandonnee', maj_a = ? WHERE id = ?").run(maintenant, o.id);
          abandonnees++;
        }
      } else if (!sansRattrapage && ouvertesPassees.length > 0) {
        // S'il y a déjà une occurrence aujourd'hui OU plusieurs vieilles occurrences passées non faites,
        // on ne garde qu'une seule occurrence active à rattraper (pas de doublon de la même routine).
        const occAujourdhui = d
          .prepare("SELECT id FROM taches WHERE recurrence_id = ? AND supprimee = 0 AND etat = 'a_faire' AND occurrence = ?")
          .get(rec.id, aujourdhui);
        const aAbandonner = occAujourdhui ? ouvertesPassees : ouvertesPassees.slice(0, -1);
        for (const o of aAbandonner) {
          d.prepare("UPDATE taches SET etat = 'abandonnee', maj_a = ? WHERE id = ?").run(maintenant, o.id);
          abandonnees++;
        }
      }
    }
  });

  return { creees, abandonnees };
}

/**
 * Déroule un événement récurrent de l'agenda entre `debutMs` et `finMs` (exclusif),
 * en conservant l'heure murale dans son fuseau `ev.tz`.
 */
export function deroulerEvenementRecurrent(ev, debutMs, finMs) {
  const tz = ev.tz || TZ;
  const parsed = parserRrule(ev.recurrence, tz);
  if (!parsed) return [];

  const exceptions = typeof ev.exceptions === "string" ? lireJSON(ev.exceptions, {}) : ev.exceptions || {};
  const exdates = new Set(Array.isArray(exceptions?.exdates) ? exceptions.exdates : []);
  const surcharges = exceptions?.surcharges || {};

  if (ev.journee) {
    const depart = ev.jour_debut || ev.jourDebut || jourLocalDe(debutMs, tz);
    const nbJours = ev.jour_fin && ev.jour_debut
      ? Math.max(1, Math.round((instantMural(ev.jour_fin, 12, 0, "UTC") - instantMural(ev.jour_debut, 12, 0, "UTC")) / JOUR_MS))
      : 1;
    const duJour = ajouterJoursISO(jourLocalDe(debutMs, tz), -nbJours);
    const auJour = jourLocalDe(finMs, tz);
    const jours = joursOccurrences(parsed, { departJour: depart > duJour ? depart : depart, duJour: depart > duJour ? depart : duJour, auJour, exdates: [...exdates], tz });
    return jours.map((j) => ({
      ...ev,
      id: `${ev.id}~${j}`,
      serieId: ev.id,
      jour_debut: j,
      jour_fin: ajouterJoursISO(j, nbJours),
    }));
  }

  if (!Number.isFinite(ev.debut)) return [];
  const dureeMs = Number.isFinite(ev.fin) && ev.fin > ev.debut ? ev.fin - ev.debut : 60 * MIN;
  const muraleOrigine = partiesMurales(ev.debut, tz);
  const departJour = muraleOrigine.jour;
  const duFenetre = ajouterJoursISO(jourLocalDe(debutMs - dureeMs, tz), -1);
  const auFenetre = ajouterJoursISO(jourLocalDe(finMs, tz), 1);
  const duEffectif = departJour > duFenetre ? departJour : duFenetre;
  if (duEffectif > auFenetre) return [];

  const jours = joursOccurrences(parsed, {
    departJour,
    duJour: duEffectif,
    auJour: auFenetre,
    exdates: [...exdates],
    tz,
  });

  const occs = [];
  for (const j of jours) {
    if (exdates.has(j)) continue;
    const sur = surcharges[j];
    if (sur?.annule) continue;
    const deb = sur?.debut ?? instantMural(j, muraleOrigine.hour, muraleOrigine.minute, tz);
    const fin = sur?.fin ?? deb + dureeMs;
    if (fin <= debutMs || deb >= finMs) continue;
    occs.push({
      ...ev,
      id: `${ev.id}~${j}`,
      serieId: ev.id,
      occurrenceJour: j,
      debut: deb,
      fin,
      ...(sur?.titre ? { titre: sur.titre } : {}),
      ...(sur?.lieu !== undefined ? { lieu: sur.lieu } : {}),
    });
  }
  return occs;
}
