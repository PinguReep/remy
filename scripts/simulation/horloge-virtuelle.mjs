// Horloge virtuelle pour le labo de simulation de Rémy.
//
// Peut s'utiliser de deux façons :
//   1. Préchargée sur `server.js` via `node --import ./scripts/simulation/horloge-virtuelle.mjs server.js`
//      avec `REMY_SIM_HORLOGE_FICHIER=<chemin>` (ou `REMY_SIM_NOW=<ms>`).
//      Seules `Date.now()` et `new Date()` sans argument lisent l'horloge
//      virtuelle : les timers Node (`setTimeout`, `AbortSignal.timeout`) gardent
//      l'horloge temps réel pour que le réseau et SQLite ne figent jamais.
//   2. Importée depuis un script de simulation (`creerControleurHorloge`) pour
//      piloter le temps (sauter au lendemain, simuler 3 semaines, 1h du matin…).

import fs from "node:fs";

const DateReelle = globalThis.Date;
const nowReel = DateReelle.now.bind(DateReelle);

function lireEtatFichier(fichier) {
  try {
    const brut = fs.readFileSync(fichier, "utf8");
    const j = JSON.parse(brut);
    if (typeof j?.now !== "number" || !Number.isFinite(j.now)) return null;
    const vitesse = typeof j.vitesse === "number" && Number.isFinite(j.vitesse) ? j.vitesse : 1;
    const baseReelle = typeof j.baseReelle === "number" && Number.isFinite(j.baseReelle) ? j.baseReelle : nowReel();
    return { now: j.now, vitesse, baseReelle };
  } catch {
    return null;
  }
}

export function installerHorlogeVirtuelle({ fichier = process.env.REMY_SIM_HORLOGE_FICHIER, debutMs = process.env.REMY_SIM_NOW ? Number(process.env.REMY_SIM_NOW) : null } = {}) {
  if (!fichier && !Number.isFinite(debutMs)) return false;
  if (globalThis.__REMY_SIM_HORLOGE_INSTALLEE) return true;

  let cache = { luA: 0, etat: Number.isFinite(debutMs) ? { now: debutMs, vitesse: 1, baseReelle: nowReel() } : null };

  function maintenantVirtuel() {
    const tReel = nowReel();
    if (fichier && tReel - cache.luA >= 5) {
      const lu = lireEtatFichier(fichier);
      if (lu) cache.etat = lu;
      cache.luA = tReel;
    }
    if (!cache.etat) return tReel;
    const ecoule = Math.max(0, tReel - cache.etat.baseReelle);
    return Math.round(cache.etat.now + ecoule * cache.etat.vitesse);
  }

  class DateVirtuelle extends DateReelle {
    constructor(...args) {
      if (args.length === 0) super(maintenantVirtuel());
      else super(...args);
    }
    static now() {
      return maintenantVirtuel();
    }
    static parse(s) {
      return DateReelle.parse(s);
    }
    static UTC(...args) {
      return DateReelle.UTC(...args);
    }
  }

  // `Date()` appelé sans `new` doit renvoyer une chaîne comme l'original.
  const DateProxy = new Proxy(DateVirtuelle, {
    apply(_cible, _thisArg, args) {
      return args.length === 0 ? new DateReelle(maintenantVirtuel()).toString() : DateReelle(...args);
    },
  });

  globalThis.Date = DateProxy;
  globalThis.__REMY_SIM_HORLOGE_INSTALLEE = true;
  globalThis.__REMY_SIM_NOW_REEL = nowReel;
  return true;
}

/** Contrôleur côté orchestrateur : pilote le fichier d'horloge partagé avec server.js. */
export function creerControleurHorloge(fichier, debutMs = DateReelle.parse("2026-12-07T08:00:00Z"), { vitesse = 0 } = {}) {
  let etat = { now: debutMs, vitesse, baseReelle: nowReel() };
  const ecrire = () => {
    const payload = JSON.stringify(etat);
    const tmp = `${fichier}.tmp`;
    try {
      fs.writeFileSync(tmp, payload, "utf8");
      fs.renameSync(tmp, fichier);
    } catch (err) {
      // Sous Windows, renameSync peut renvoyer EPERM/EBUSY si server.js lit le fichier
      // au même instant : écriture directe de ce JSON court (~60 octets) en repli sûr.
      if (err?.code === "EPERM" || err?.code === "EBUSY") {
        fs.writeFileSync(fichier, payload, "utf8");
        try {
          fs.rmSync(tmp, { force: true });
        } catch {}
        return;
      }
      throw err;
    }
  };
  ecrire();

  function maintenant() {
    const ecoule = Math.max(0, nowReel() - etat.baseReelle);
    return Math.round(etat.now + ecoule * etat.vitesse);
  }

  function fixer(ms, { nouvelleVitesse = etat.vitesse } = {}) {
    etat = { now: Math.round(ms), vitesse: nouvelleVitesse, baseReelle: nowReel() };
    ecrire();
    return etat.now;
  }

  function avancer(deltaMs) {
    return fixer(maintenant() + deltaMs);
  }

  /** Avance de `jours` jours et place l'heure en Europe/Paris (hiver = UTC+1, été = UTC+2). */
  function fixerJourEtHeure(baseJourMs, jours = 0, heureParis = 9, minute = 0) {
    const cible = new DateReelle(baseJourMs + jours * 86_400_000);
    const parties = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Paris",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .formatToParts(cible)
        .map((p) => [p.type, p.value]),
    );
    const naif = DateReelle.UTC(+parties.year, +parties.month - 1, +parties.day, heureParis, minute, 0);
    const p2 = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Paris",
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
        .formatToParts(new DateReelle(naif))
        .map((p) => [p.type, p.value]),
    );
    const decal = DateReelle.UTC(+p2.year, +p2.month - 1, +p2.day, +p2.hour, +p2.minute) - naif;
    return fixer(naif - decal);
  }

  return {
    fichier,
    maintenant,
    fixer,
    avancer,
    fixerJourEtHeure,
    iso: () => new DateReelle(maintenant()).toISOString(),
  };
}

// Auto-installation lorsqu'importé via `node --import ./scripts/simulation/horloge-virtuelle.mjs`.
if (process.env.REMY_SIM_HORLOGE_FICHIER || process.env.REMY_SIM_NOW) {
  installerHorlogeVirtuelle();
}
