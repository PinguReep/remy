// Test de fumée final contre les deux DGX Sparks (DeepSeek-V4.1-Flash) sur base jetable.
//
// Usage (sans JAMAIS lire ni afficher remy.env) :
//   node --env-file="%USERPROFILE%\.remy\remy.env" scripts/simulation/smoke-sparks.mjs
//
// Garanties d'étanchéité :
//   - Aucune adresse réelle, aucun jeton et aucun secret n'est affiché.
//   - Base SQLite et coffre Obsidian 100 % jetables dans %TEMP% (effacés en fin de run).
//   - Port libre dédié (jamais 3000), zéro appel Motion réel, zéro appel Google réel,
//     REMY_SECOURS_CLOUD=off, conversation privée testée pour vérifier 0 $ et local=true.

import { sonderSparks, resumeSparks } from "../../lib/sparks.js";
import { demarrerLabo } from "./lancer-labo.mjs";

async function main() {
  if (!process.env.REMY_GLM_URL) {
    console.error("❌ REMY_GLM_URL absent. Lance ce script avec :");
    console.error('   node --env-file="%USERPROFILE%\\.remy\\remy.env" scripts/simulation/smoke-sparks.mjs');
    process.exit(1);
  }

  console.log("1. Sonde des DGX Sparks (sans afficher d'adresse ni de jeton)...");
  const etatSparks = await sonderSparks({ maxAgeMs: 0 });
  console.log("  ", resumeSparks(etatSparks));
  const joignables = (etatSparks.sparks || []).filter((s) => s.joignable).length;
  if (joignables === 0) {
    console.error("❌ Aucune Spark joignable : arrêt du test de fumée.");
    process.exit(1);
  }

  console.log("2. Démarrage d'une instance isolée de Rémy (base jetable %TEMP%, sans Motion/Google réels)...");
  const labo = await demarrerLabo({
    port: 0,
    cerveau: "sparks",
    avecFauxMotion: true,
    avecFauxAgenda: false,
    nom: "smoke-sparks",
  });

  try {
    await labo.initialiserSam();

    // Santé du serveur
    const health = await labo.api("GET", "/api/health", undefined, { timeoutMs: 20_000 });
    if (!health.ok) throw new Error(`/api/health a répondu ${health.status}`);
    console.log(`   ✅ /api/health OK (${health.ms} ms) · cerveau = ${health.body?.cerveau || "local"}`);

    // Test 1 : Analyse de capture réelle sur DeepSeek-V4.1-Flash
    console.log("3. Test réel /api/capture/analyser (courses + tâche)...");
    const cap = await labo.api(
      "POST",
      "/api/capture/analyser",
      { texte: "tomates, lait, œufs ; et prépare la démo SaaS Atelier pour jeudi (1 heure)" },
      { timeoutMs: 90_000 },
    );
    if (!cap.ok || !Array.isArray(cap.body?.elements) || !cap.body.elements.length) {
      throw new Error(`/api/capture/analyser a échoué (${cap.status}) : ${JSON.stringify(cap.body).slice(0, 200)}`);
    }
    const natures = cap.body.elements.map((e) => e.nature);
    console.log(`   ✅ Capture classée en ${cap.ms} ms · modèle=${cap.body.modele} · natures=[${natures.join(", ")}]`);

    // Test 2 : Conseil du moment sur base jetable
    console.log("4. Test réel /api/conseil (déclenchement + lecture)...");
    labo.fauxMotion.ajouter({
      id: "smoke-t1",
      name: "Préparer la démo SaaS Atelier",
      duration: 45,
      priority: "HIGH",
      dueDate: new Date(labo.horloge.maintenant() + 4 * 3_600_000).toISOString(),
    });
    const renouv = await labo.api("POST", "/api/conseil/renouveler", { type: "maintenant" }, { timeoutMs: 30_000 });
    if (!renouv.ok) throw new Error(`/api/conseil/renouveler a répondu ${renouv.status}`);
    let conseilLu = null;
    for (let i = 0; i < 30; i++) {
      const c = await labo.api("GET", "/api/conseil?type=maintenant", undefined, { timeoutMs: 15_000, ignorerMetrique: true });
      if (c.ok && c.body?.conseil?.texte && !c.body.enCours) {
        conseilLu = c.body.conseil;
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!conseilLu?.texte) throw new Error("Aucun conseil généré par le modèle local en 30 s.");
    console.log(`   ✅ Conseil reçu : « ${conseilLu.texte.slice(0, 120)} »`);

    // Test 3 : Conversation privée en streaming SSE (doit rester 100 % locale, 0 $)
    console.log("5. Test réel chat SSE privé (étanchéité cloud + 0 $)...");
    const conv = await labo.api("POST", "/api/conversations", { prive: true });
    if (!conv.ok || !conv.body?.id) throw new Error(`Création conversation privée échouée (${conv.status})`);
    const msg = await labo.api(
      "POST",
      `/api/conversations/${conv.body.id}/messages`,
      { text: "Réponds en une phrase courte : quelle est ta mission de directeur de cabinet ?" },
      { sse: true, timeoutMs: 90_000 },
    );
    const errSse = (msg.events || []).find((e) => e.event === "error");
    if (!msg.ok || errSse) {
      throw new Error(`Chat SSE privé en échec (${msg.status}) : ${JSON.stringify(errSse?.data || msg.brut.slice(0, 200))}`);
    }
    const texteSse = (msg.events || [])
      .filter((e) => e.event === "delta" || e.event === "text" || e.event === "message")
      .map((e) => (typeof e.data === "string" ? e.data : e.data?.text || e.data?.delta || ""))
      .join("")
      .trim();
    if (!texteSse) {
      throw new Error(`Chat SSE privé sans texte reçu : ${msg.brut.slice(0, 300)}`);
    }
    const couts = await labo.api("GET", "/api/costs");
    const entrees = couts.body?.entries || couts.body?.entrees || [];
    const coutTotalUsd = entrees.reduce((s, e) => s + (Number(e.usd) || 0), 0);
    if (coutTotalUsd !== 0) {
      throw new Error(`Coût non nul détecté en mode local : ${coutTotalUsd} $`);
    }
    console.log(`   ✅ Chat SSE privé OK (${msg.ms} ms) · réponse = « ${texteSse.slice(0, 100)} » · coût = 0 $ (${entrees.length} entrées local)`);

    labo.collecteur.enregistrerIndicateur("sparksJoignables", `${joignables}/${etatSparks.sparks.length}`);
    labo.collecteur.enregistrerIndicateur("modeleCapture", cap.body.modele);
    labo.collecteur.enregistrerIndicateur("captureNatures", natures);
    labo.collecteur.enregistrerIndicateur("captureLatenceMs", cap.ms);
    labo.collecteur.enregistrerIndicateur("conseilRecu", Boolean(conseilLu?.texte));
    labo.collecteur.enregistrerIndicateur("chatPriveLatenceMs", msg.ms);
    labo.collecteur.enregistrerIndicateur("coutTotalUsd", coutTotalUsd);

    console.log("\n🎉 Smoke test Sparks PASS !");
    console.log(labo.collecteur.genererRapportMarkdown());
  } finally {
    await labo.fermer();
  }
}

main().catch((err) => {
  console.error("❌ Échec smoke-sparks :", err.message);
  process.exit(1);
});
