// Faux serveur agenda (Google Calendar simplifié) en mémoire sur 127.0.0.1.
// Permet au labo d'injecter des rendez-vous fixes, des soirées protégées et des
// RDV imprévus même lorsque le serveur tourne en mode compatibilité Google,
// sans jamais contacter Google.

import http from "node:http";

export async function demarrerFauxAgenda() {
  const evenements = new Map();
  const requetes = [];
  const pannes = []; // { code, fois }
  let seq = 1;

  function ajouter({ id = `ev-${seq++}`, summary, start, end, location = "", description = "", attendees = [] }) {
    const ev = {
      id,
      status: "confirmed",
      summary: summary || `Rendez-vous ${id}`,
      start: typeof start === "string" ? { dateTime: start } : start,
      end: typeof end === "string" ? { dateTime: end } : end,
      ...(location ? { location } : {}),
      ...(description ? { description } : {}),
      ...(attendees.length ? { attendees } : {}),
    };
    evenements.set(id, ev);
    return ev;
  }

  const serveur = http.createServer((req, res) => {
    let brut = "";
    req.on("data", (c) => (brut += c));
    req.on("end", () => {
      const u = new URL(req.url, "http://127.0.0.1");
      let json = null;
      try {
        json = brut ? JSON.parse(brut) : null;
      } catch {}
      requetes.push({ methode: req.method, chemin: u.pathname + u.search, corps: json });

      const p = pannes.find((x) => x.fois > 0);
      if (p) {
        p.fois--;
        if (p.code === 0) return req.socket.destroy();
        res.writeHead(p.code, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { code: p.code, message: `Panne agenda simulée ${p.code}` } }));
      }

      const repondre = (code, corps) => {
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(corps === undefined ? "" : JSON.stringify(corps));
      };

      if (u.pathname.endsWith("/events") && req.method === "GET") {
        const min = u.searchParams.get("timeMin") ? Date.parse(u.searchParams.get("timeMin")) : -Infinity;
        const max = u.searchParams.get("timeMax") ? Date.parse(u.searchParams.get("timeMax")) : Infinity;
        const items = [...evenements.values()].filter((ev) => {
          const d = Date.parse(ev.start?.dateTime || ev.start?.date || "");
          const f = Date.parse(ev.end?.dateTime || ev.end?.date || "") || d;
          return Number.isFinite(d) && f >= min && d <= max;
        });
        return repondre(200, { kind: "calendar#events", items });
      }
      if (u.pathname.endsWith("/events") && req.method === "POST") {
        return repondre(200, ajouter(json || {}));
      }
      const m = u.pathname.match(/\/events\/([^/]+)$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const ev = evenements.get(id);
        if (!ev) return repondre(404, { error: { message: "Not found" } });
        if (req.method === "GET") return repondre(200, ev);
        if (req.method === "DELETE") {
          evenements.delete(id);
          return repondre(204);
        }
        if (req.method === "PATCH" || req.method === "PUT") {
          Object.assign(ev, json || {});
          return repondre(200, ev);
        }
      }
      return repondre(200, { ok: true });
    });
  });

  await new Promise((r) => serveur.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${serveur.address().port}`,
    evenements,
    requetes,
    pannes,
    ajouter,
    fermer: () => new Promise((r) => (serveur.closeAllConnections?.(), serveur.close(() => r()))),
  };
}
