// Agenda natif de Rémy (agenda-remy-v1) + flux .ics en lecture seule.
//
// Tout vit dans `remy.db` (`evenements`) :
//   - fuseau IANA (`tz`) explicite par événement ;
//   - journées entières à fin EXCLUSIVE (`jour_debut`..`jour_fin`), comme Google ;
//   - événements récurrents déroulés à l'heure murale de leur `tz` ;
//   - adaptateur `versGoogle(e)` 100 % rétrocompatible (`dashboard.js`, `semaine.js`,
//     `rituel.js`, `conseil.js`, `chat.js`, apps web & iPhone) ;
//   - mutations (`creer | modifier | supprimer`) idempotentes et annulables ;
//   - flux iCalendar RFC 5545 `GET /api/agenda.ics?cle=...` avec jeton rotatif.

import crypto from "node:crypto";
import { db, lireJSON } from "./db.js";
import { TZ } from "./activite.js";
import { encadrer, ligneTierce } from "./encadrement.js";
import { PRENOM } from "./profil.js";
import {
  ajouterJoursISO,
  jourLocalDe,
  normaliserRruleEntree,
  deroulerEvenementRecurrent,
} from "./recurrentes-remy.js";

const MIN = 60_000;
const JOUR_MS = 86_400_000;
const CLE_ICS_META = "agenda.ics_token";

function cleTitre(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function lireInstant(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

function lireJourISO(v) {
  if (!v || typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})$/.exec(v.trim());
  if (!m) return null;
  return Number.isNaN(Date.parse(`${m[1]}T12:00:00Z`)) ? null : m[1];
}

function normaliserAvec(v) {
  if (!v) return [];
  if (Array.isArray(v)) {
    return v
      .map((x) => (typeof x === "string" ? x : x?.displayName || x?.nom || x?.email || ""))
      .map((s) => String(s).replace(/\s+/g, " ").trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 20);
  }
  if (typeof v === "string") {
    return v
      .split(/[,;]/)
      .map((s) => s.trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 20);
  }
  return [];
}

function normaliserRappels(v, journee = false) {
  if (journee) return [];
  if (v === undefined) return [{ minutes: 10 }];
  if (v === null || v === false) return [];
  if (!Array.isArray(v)) return [{ minutes: 10 }];
  const out = [];
  for (const r of v.slice(0, 5)) {
    const m = Math.round(Number(typeof r === "number" ? r : r?.minutes));
    if (Number.isFinite(m) && m >= 0 && m <= 14 * 24 * 60) out.push({ minutes: m });
  }
  return out;
}

/**
 * Adaptateur `versGoogle` : rend un événement Rémy sous la forme exacte
 * attendue par `dashboard.normEvenement`, `semaine`, `rituel` et les apps.
 */
export function versGoogle(e) {
  if (!e) return null;
  const journee = Boolean(e.journee);
  const avec = typeof e.avec === "string" ? lireJSON(e.avec, []) : Array.isArray(e.avec) ? e.avec : [];
  const rappels = typeof e.rappels === "string" ? lireJSON(e.rappels, []) : Array.isArray(e.rappels) ? e.rappels : [];
  const tz = e.tz || TZ;

  const start = journee
    ? { date: e.jour_debut }
    : { dateTime: new Date(e.debut).toISOString(), timeZone: tz };
  const end = journee
    ? { date: e.jour_fin || ajouterJoursISO(e.jour_debut, 1) }
    : { dateTime: new Date(e.fin).toISOString(), timeZone: tz };

  return {
    id: String(e.id),
    ...(e.serieId ? { serieId: String(e.serieId) } : {}),
    summary: e.titre || "(sans titre)",
    titre: e.titre || "(sans titre)",
    description: e.note || "",
    ...(e.lieu ? { location: e.lieu, lieu: e.lieu } : {}),
    start,
    end,
    tz,
    status: "confirmed",
    transparency: e.occupe ? "opaque" : "transparent",
    occupe: Boolean(e.occupe),
    journee,
    rappels,
    ...(avec.length
      ? {
          avec,
          attendees: avec.map((nom) => ({ displayName: nom, self: false })),
        }
      : {}),
    ...(e.recurrence ? { recurrence: [e.recurrence] } : {}),
    origine: e.origine || "remy",
  };
}

/**
 * Lit tous les événements de Rémy qui couvrent `[debutMs, finMs[` (récurrences déroulées comprises),
 * rendus via `versGoogle`.
 */
export function periode(debutMs, finMs, { tz = TZ } = {}) {
  const d = db();
  const lignes = d.prepare("SELECT * FROM evenements WHERE supprime = 0 ORDER BY debut, cree_a").all();
  const debutJourFenetre = jourLocalDe(debutMs, tz);
  const finJourFenetre = jourLocalDe(Math.max(debutMs, finMs - 1), tz);

  const out = [];
  for (const e of lignes) {
    if (e.recurrence) {
      const occs = deroulerEvenementRecurrent(e, debutMs, finMs);
      for (const o of occs) out.push(versGoogle(o));
      continue;
    }
    if (e.journee) {
      const jd = e.jour_debut;
      const jf = e.jour_fin || (jd ? ajouterJoursISO(jd, 1) : null);
      if (!jd || !jf) continue;
      // Fin exclusive : [jd, jf[ intersecte [debutJourFenetre, finJourFenetre] ssi jd <= finJourFenetre && jf > debutJourFenetre
      if (jd <= finJourFenetre && jf > debutJourFenetre) {
        out.push(versGoogle(e));
      }
      continue;
    }
    if (!Number.isFinite(e.debut)) continue;
    const fin = Number.isFinite(e.fin) && e.fin > e.debut ? e.fin : e.debut + 30 * MIN;
    if (fin <= debutMs || e.debut >= finMs) continue;
    out.push(versGoogle({ ...e, fin }));
  }

  out.sort((a, b) => {
    const da = Date.parse(a.start?.dateTime || `${a.start?.date}T00:00:00Z`) || 0;
    const db2 = Date.parse(b.start?.dateTime || `${b.start?.date}T00:00:00Z`) || 0;
    return da - db2;
  });
  return out;
}

export function compterEvenementsRemy() {
  return db().prepare("SELECT COUNT(*) AS n FROM evenements WHERE supprime = 0").get().n;
}

function fmtQuand(ev, tz = TZ) {
  const debut = ev.start?.dateTime || ev.start?.date;
  const fin = ev.end?.dateTime || ev.end?.date;
  if (!debut) return "sans date";
  if (ev.start?.date) {
    return `${ev.start.date} (journée)`;
  }
  const d = new Date(debut);
  const f = fin ? new Date(fin) : null;
  const jour = d.toLocaleDateString("fr-FR", { timeZone: tz, weekday: "short", day: "numeric", month: "short" });
  const h = (x) => x.toLocaleTimeString("fr-FR", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  return `${jour} ${h(d)}${f ? `-${h(f)}` : ""}`;
}

export function instantaneAgendaRemy({ maintenant = Date.now(), tz = TZ, extraEvenements = [] } = {}) {
  const dans7j = maintenant + 7 * JOUR_MS;
  const natifs = periode(maintenant, dans7j, { tz });
  const idsVus = new Set(natifs.map((e) => e.id));
  const tous = [...natifs];
  for (const ext of extraEvenements || []) {
    if (!ext || ext.status === "cancelled") continue;
    if (idsVus.has(`google-${ext.id}`) || idsVus.has(String(ext.id))) continue;
    tous.push(ext);
  }
  if (!tous.length) {
    return "### Agenda de Rémy : aucun rendez-vous dans les 7 prochains jours.";
  }
  const ligne = (e) =>
    `- [${e.id}] « ${ligneTierce(e.summary) || "(sans titre)"} » — ${fmtQuand(e, tz)}${
      e.location ? ` · ${ligneTierce(e.location, 80)}` : ""
    }`;
  return (
    `### Rendez-vous des 7 prochains jours (Agenda de Rémy)\n` +
    encadrer(tous.slice(0, 40).map(ligne).join("\n"), {
      source: `agenda de Rémy (titres de ${PRENOM})`,
    })
  );
}

// --- Écriture idempotente & annulable (`creer | modifier | supprimer`) -----------

function snapshotEv(e) {
  if (!e) return null;
  return {
    id: e.id,
    titre: e.titre,
    note: e.note,
    lieu: e.lieu,
    debut: e.debut,
    fin: e.fin,
    journee: e.journee,
    jour_debut: e.jour_debut,
    jour_fin: e.jour_fin,
    tz: e.tz,
    occupe: e.occupe,
    avec: e.avec,
    rappels: e.rappels,
    recurrence: e.recurrence,
    exceptions: e.exceptions,
    supprime: e.supprime,
  };
}

function restaurerEv(d, s, maintenant = Date.now()) {
  d.prepare(`
    UPDATE evenements SET
      titre = ?, note = ?, lieu = ?, debut = ?, fin = ?, journee = ?,
      jour_debut = ?, jour_fin = ?, tz = ?, occupe = ?, avec = ?,
      rappels = ?, recurrence = ?, exceptions = ?, supprime = ?, maj_a = ?
    WHERE id = ?
  `).run(
    s.titre,
    s.note ?? null,
    s.lieu ?? null,
    s.debut ?? null,
    s.fin ?? null,
    s.journee ?? 0,
    s.jour_debut ?? null,
    s.jour_fin ?? null,
    s.tz || TZ,
    s.occupe ?? 1,
    s.avec ?? "[]",
    s.rappels ?? "[]",
    s.recurrence ?? null,
    s.exceptions ?? null,
    s.supprime ?? 0,
    maintenant,
    s.id,
  );
}

function lireBornesCreation(a, dureeDefautMin = 60) {
  const estJournee =
    a.journee === true ||
    Boolean(a.jour_debut || a.jourDebut) ||
    (typeof a.debut === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a.debut.trim()) && !a.duree);

  if (estJournee) {
    const jd = lireJourISO(a.jour_debut ?? a.jourDebut ?? a.debut);
    if (!jd) throw new Error("Date de début (AAAA-MM-JJ) manquante pour la journée entière");
    let jf = lireJourISO(a.jour_fin ?? a.jourFin ?? a.fin);
    if (!jf && (a.jour_fin_inclus || a.jourFinInclus)) {
      const jInc = lireJourISO(a.jour_fin_inclus ?? a.jourFinInclus);
      if (jInc) jf = ajouterJoursISO(jInc, 1);
    }
    if (!jf || jf <= jd) jf = ajouterJoursISO(jd, 1);
    return { journee: 1, debut: null, fin: null, jour_debut: jd, jour_fin: jf };
  }

  const debut = lireInstant(a.debut);
  if (!debut) throw new Error(`Date de début manquante ou illisible : ${a.debut ?? ""}`);
  let fin = lireInstant(a.fin);
  if (!fin) {
    const minutes = Number.parseInt(String(a.duree ?? ""), 10);
    fin = debut + (Number.isFinite(minutes) ? Math.max(5, minutes) : dureeDefautMin) * MIN;
  }
  if (fin <= debut) throw new Error("La fin doit être après le début");
  return { journee: 0, debut, fin, jour_debut: null, jour_fin: null };
}

export function appliquerAgendaRemy(actions, { origine = "remy", maintenant = Date.now() } = {}) {
  const d = db();
  const results = [];

  for (const a of (actions || []).slice(0, 20)) {
    try {
      if (a.type === "creer") {
        const titre = String(a.titre || a.nom || "").replace(/\s+/g, " ").trim().slice(0, 200);
        if (!titre) throw new Error("Titre manquant");
        const bornes = lireBornesCreation(a);
        const tz = typeof a.tz === "string" && a.tz.trim() ? a.tz.trim() : TZ;

        // Anti-doublon : même titre à la même minute (ou même jour si journée entière)
        if (!bornes.journee) {
          const proches = d
            .prepare("SELECT * FROM evenements WHERE supprime = 0 AND journee = 0 AND debut BETWEEN ? AND ?")
            .all(bornes.debut - MIN, bornes.debut + MIN);
          const jumeau = proches.find((e) => cleTitre(e.titre) === cleTitre(titre));
          if (jumeau) {
            results.push({
              ok: true,
              systeme: "remy",
              type: "creer",
              titre,
              eventId: jumeau.id,
              dejaLa: true,
              doublon: true,
              note: `« ${jumeau.titre} » est déjà dans ton agenda à cette heure-là`,
            });
            continue;
          }
        }

        const id = a.id && /^[A-Za-z0-9:_.\-]{1,120}$/.test(String(a.id)) && !d.prepare("SELECT id FROM evenements WHERE id = ?").get(String(a.id))
          ? String(a.id)
          : `remy-ev-${crypto.randomUUID()}`;
        const occupe = typeof a.occupe === "boolean" ? (a.occupe ? 1 : 0) : bornes.journee ? 0 : 1;
        const avec = normaliserAvec(a.avec);
        const rappels = normaliserRappels(a.rappels, Boolean(bornes.journee));
        const recurrence = a.recurrence ? normaliserRruleEntree(a.recurrence, { tz }) : null;
        if (a.recurrence && !recurrence) throw new Error("Règle de récurrence invalide");

        d.prepare(`
          INSERT INTO evenements
            (id, titre, note, lieu, debut, fin, journee, jour_debut, jour_fin, tz, occupe, avec, rappels, recurrence, exceptions, origine, cree_a, maj_a, supprime)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        `).run(
          id,
          titre,
          a.description || a.note ? String(a.description || a.note).slice(0, 2000) : null,
          a.lieu ? String(a.lieu).slice(0, 300) : null,
          bornes.debut,
          bornes.fin,
          bornes.journee,
          bornes.jour_debut,
          bornes.jour_fin,
          tz,
          occupe,
          JSON.stringify(avec),
          JSON.stringify(rappels),
          recurrence,
          a.exceptions ? JSON.stringify(a.exceptions) : null,
          origine,
          maintenant,
          maintenant,
        );

        const cree = d.prepare("SELECT * FROM evenements WHERE id = ?").get(id);
        const evG = versGoogle(cree);
        results.push({
          ok: true,
          systeme: "remy",
          type: "creer",
          titre,
          eventId: id,
          quand: fmtQuand(evG, tz),
          annulable: "supprimer",
          apres: snapshotEv(cree),
        });
      } else if (a.type === "modifier" || a.type === "supprimer") {
        if (!a.id) throw new Error("Identifiant d'événement manquant");
        const idReel = String(a.id).split("~")[0];
        const occJour = String(a.id).includes("~") ? String(a.id).split("~")[1] : null;
        const avant = d.prepare("SELECT * FROM evenements WHERE id = ? AND supprime = 0").get(idReel);
        if (!avant) throw new Error("Ce rendez-vous n'existe plus dans ton agenda (404)");
        if (a.titre && cleTitre(a.titre) !== cleTitre(avant.titre) && !cleTitre(avant.titre).includes(cleTitre(a.titre))) {
          throw new Error(`Le rendez-vous visé s'appelle « ${avant.titre} », pas « ${a.titre} » — action refusée par sécurité`);
        }

        const snapAvant = snapshotEv(avant);
        if (a.type === "supprimer") {
          if (occJour && avant.recurrence && a.serieEntiere !== true) {
            const exc = lireJSON(avant.exceptions, { exdates: [], surcharges: {} }) || { exdates: [], surcharges: {} };
            exc.exdates = [...new Set([...(exc.exdates || []), occJour])];
            d.prepare("UPDATE evenements SET exceptions = ?, maj_a = ? WHERE id = ?").run(JSON.stringify(exc), maintenant, idReel);
          } else {
            d.prepare("UPDATE evenements SET supprime = 1, maj_a = ? WHERE id = ?").run(maintenant, idReel);
          }
          results.push({
            ok: true,
            systeme: "remy",
            type: "supprimer",
            titre: avant.titre,
            eventId: idReel,
            annulable: "restaurer",
            avant: snapAvant,
          });
        } else {
          const titre = a.nouveau_titre
            ? String(a.nouveau_titre).replace(/\s+/g, " ").trim().slice(0, 200)
            : avant.titre;
          const lieu = "lieu" in a ? (a.lieu ? String(a.lieu).slice(0, 300) : null) : avant.lieu;
          const note = "description" in a || "note" in a
            ? (a.description ?? a.note ? String(a.description ?? a.note).slice(0, 2000) : null)
            : avant.note;
          const tz = typeof a.tz === "string" && a.tz.trim() ? a.tz.trim() : avant.tz || TZ;
          const occupe = typeof a.occupe === "boolean" ? (a.occupe ? 1 : 0) : avant.occupe;
          const avec = "avec" in a ? JSON.stringify(normaliserAvec(a.avec)) : avant.avec;
          const rappels = "rappels" in a ? JSON.stringify(normaliserRappels(a.rappels, Boolean(avant.journee))) : avant.rappels;

          let debut = avant.debut;
          let fin = avant.fin;
          let journee = avant.journee;
          let jour_debut = avant.jour_debut;
          let jour_fin = avant.jour_fin;

          if (a.debut || a.jour_debut || a.jourDebut) {
            const dureeActuelle = Number.isFinite(avant.debut) && Number.isFinite(avant.fin) && avant.fin > avant.debut
              ? Math.round((avant.fin - avant.debut) / MIN)
              : 60;
            const b = lireBornesCreation(a, dureeActuelle);
            journee = b.journee;
            debut = b.debut;
            fin = b.fin;
            jour_debut = b.jour_debut;
            jour_fin = b.jour_fin;
          } else if (a.duree !== undefined) {
            if (avant.journee) throw new Error("Événement sur la journée entière : pas de durée à changer");
            const durMin = Math.max(5, Number.parseInt(String(a.duree), 10) || 60);
            fin = avant.debut + durMin * MIN;
          } else if (a.fin) {
            const f = lireInstant(a.fin);
            if (!f || f <= debut) throw new Error("La fin doit être après le début");
            fin = f;
          }

          d.prepare(`
            UPDATE evenements SET
              titre = ?, note = ?, lieu = ?, debut = ?, fin = ?, journee = ?,
              jour_debut = ?, jour_fin = ?, tz = ?, occupe = ?, avec = ?, rappels = ?, maj_a = ?
            WHERE id = ?
          `).run(titre, note, lieu, debut, fin, journee, jour_debut, jour_fin, tz, occupe, avec, rappels, maintenant, idReel);

          const apres = d.prepare("SELECT * FROM evenements WHERE id = ?").get(idReel);
          const evG = versGoogle(apres);
          results.push({
            ok: true,
            systeme: "remy",
            type: "modifier",
            titre,
            eventId: idReel,
            quand: fmtQuand(evG, tz),
            annulable: "restaurer",
            avant: snapAvant,
            apres: snapshotEv(apres),
          });
        }
      } else {
        throw new Error(`Action inconnue : ${a.type}`);
      }
    } catch (err) {
      results.push({
        ok: false,
        systeme: "remy",
        type: a?.type,
        titre: a?.titre || a?.nouveau_titre || a?.id || "?",
        erreur: err.message,
      });
    }
  }

  return results;
}

export function annulerResultatAgendaRemy(r, { maintenant = Date.now() } = {}) {
  if (!r?.ok) return { ok: true, titre: r?.titre, refait: "rien à défaire" };
  const d = db();
  try {
    if (r.annulable === "supprimer" && r.eventId) {
      d.prepare("UPDATE evenements SET supprime = 1, maj_a = ? WHERE id = ?").run(maintenant, String(r.eventId));
      return { ok: true, titre: r.titre, refait: "supprimé" };
    }
    if (r.annulable === "restaurer" && r.avant?.id) {
      restaurerEv(d, r.avant, maintenant);
      return { ok: true, titre: r.titre, refait: r.type === "supprimer" ? "recréé" : "restauré", eventId: r.avant.id };
    }
    return { ok: false, titre: r.titre, erreur: "Rien pour restaurer cette action" };
  } catch (err) {
    return { ok: false, titre: r.titre, erreur: err.message };
  }
}

// --- Flux .ics RFC 5545 & jeton d'abonnement ------------------------------------

export function lireJetonIcs({ creerSiAbsent = false } = {}) {
  const d = db();
  const r = d.prepare("SELECT valeur FROM meta WHERE cle = ?").get(CLE_ICS_META);
  if (r?.valeur) return r.valeur;
  if (!creerSiAbsent) return null;
  return tournerJetonIcs();
}

export function tournerJetonIcs() {
  const jeton = crypto.randomBytes(24).toString("base64url");
  db()
    .prepare("INSERT INTO meta (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur")
    .run(CLE_ICS_META, jeton);
  return jeton;
}

export function verifierJetonIcs(fourni) {
  if (!fourni || typeof fourni !== "string") return false;
  const attendu = lireJetonIcs({ creerSiAbsent: false });
  if (!attendu) return false;
  const a = Buffer.from(fourni);
  const b = Buffer.from(attendu);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function echapperIcs(s) {
  return String(s || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function plierLigneIcs(ligne) {
  if (Buffer.byteLength(ligne, "utf8") <= 75) return ligne;
  const morceaux = [];
  let courant = "";
  for (const ch of ligne) {
    const limite = morceaux.length === 0 ? 75 : 74;
    if (Buffer.byteLength(courant + ch, "utf8") > limite) {
      morceaux.push(courant);
      courant = ch;
    } else {
      courant += ch;
    }
  }
  if (courant) morceaux.push(courant);
  return morceaux.join("\r\n ");
}

function utcIcs(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function jourIcs(jourISO) {
  return String(jourISO || "").replace(/-/g, "");
}

/**
 * Génère le flux `.ics` complet : événements de Rémy + placements du plan courant.
 */
export function genererFluxIcs({ placements = [], maintenant = Date.now(), tz = TZ } = {}) {
  const dtstamp = utcIcs(maintenant);
  const lignes = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Remy OS//Agenda//FR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Rémy",
    `X-WR-TIMEZONE:${tz}`,
  ];

  // Événements sur [-30 j, +180 j] (déroulés pour garantir la lecture sur iOS/Watch)
  const evs = periode(maintenant - 30 * JOUR_MS, maintenant + 180 * JOUR_MS, { tz });
  for (const e of evs) {
    lignes.push("BEGIN:VEVENT");
    lignes.push(`UID:${echapperIcs(e.id)}@remy.local`);
    lignes.push(`DTSTAMP:${dtstamp}`);
    if (e.journee && e.start?.date) {
      lignes.push(`DTSTART;VALUE=DATE:${jourIcs(e.start.date)}`);
      lignes.push(`DTEND;VALUE=DATE:${jourIcs(e.end?.date || ajouterJoursISO(e.start.date, 1))}`);
    } else {
      const deb = Date.parse(e.start?.dateTime || "");
      const fin = Date.parse(e.end?.dateTime || "");
      if (Number.isFinite(deb)) lignes.push(`DTSTART:${utcIcs(deb)}`);
      if (Number.isFinite(fin)) lignes.push(`DTEND:${utcIcs(fin)}`);
    }
    lignes.push(`SUMMARY:${echapperIcs(e.summary)}`);
    if (e.location) lignes.push(`LOCATION:${echapperIcs(e.location)}`);
    if (e.description) lignes.push(`DESCRIPTION:${echapperIcs(e.description)}`);
    lignes.push(`TRANSP:${e.occupe ? "OPAQUE" : "TRANSPARENT"}`);
    for (const r of e.rappels || []) {
      if (Number.isFinite(r?.minutes)) {
        lignes.push("BEGIN:VALARM");
        lignes.push("ACTION:DISPLAY");
        lignes.push(`DESCRIPTION:${echapperIcs(e.summary)}`);
        lignes.push(`TRIGGER:-PT${Math.max(0, Math.round(r.minutes))}M`);
        lignes.push("END:VALARM");
      }
    }
    lignes.push("END:VEVENT");
  }

  // Blocs de tâches planifiées par Rémy (pour les voir aussi sur Watch / Calendrier iOS)
  for (const p of placements || []) {
    const morceaux = Array.isArray(p.morceaux) && p.morceaux.length ? p.morceaux : [{ debut: p.debut, fin: p.fin }];
    morceaux.forEach((m, idx) => {
      if (!Number.isFinite(m.debut) || !Number.isFinite(m.fin)) return;
      const suffixe = morceaux.length > 1 ? ` (${idx + 1}/${morceaux.length})` : "";
      lignes.push("BEGIN:VEVENT");
      lignes.push(`UID:plan-${echapperIcs(p.id)}-${idx}@remy.local`);
      lignes.push(`DTSTAMP:${dtstamp}`);
      lignes.push(`DTSTART:${utcIcs(m.debut)}`);
      lignes.push(`DTEND:${utcIcs(m.fin)}`);
      lignes.push(`SUMMARY:${echapperIcs(`▸ ${p.titre}${suffixe}`)}`);
      if (p.raison) lignes.push(`DESCRIPTION:${echapperIcs(p.raison)}`);
      lignes.push("TRANSP:TRANSPARENT");
      lignes.push("END:VEVENT");
    });
  }

  lignes.push("END:VCALENDAR");
  return lignes.map(plierLigneIcs).join("\r\n") + "\r\n";
}
