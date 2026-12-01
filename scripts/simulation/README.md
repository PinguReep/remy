# Labo de Simulation Empirique — Rémy

Harnais multi-scénarios 100 % isolé (port dédié `3099` ou libre, base SQLite jetable, coffre Obsidian jetable dans `%TEMP%`, horloge virtuelle contrôlable, données fictives de « Sam », zéro contact avec Motion/Google/production).

## Architecture du pont IA (Local / Hermès / Sparks)

| Mode `--cerveau` | Cible | Usage recommandé |
| --- | --- | --- |
| `mock` *(défaut)* | Serveur OpenAI-compatible local déterministe (`faux-cerveau.mjs`, `127.0.0.1`) | CI, tests de charge 150+ tâches, simulations reproductibles à 0 ms / 0 $ |
| `hermes` | Relais local OpenAI strict vers la passerelle locale Hermès (`http://127.0.0.1:8642/v1`) | Simulations intensives Vague 2 (agents personas Néon) via le profil local Hermès (`HERMES_API_KEY` en variable d'env) |
| `sparks` | DGX Sparks (ex. DeepSeek-V4.1-Flash) via `--env-file` | Test de fumée final (`smoke-sparks.mjs`) contre le vrai cerveau local de la tour |
| `custom` | Relais strict vers `--glm-url <url>` | Essais ponctuels sur un autre serveur OpenAI-compatible (Ollama, vLLM, `hermes proxy`…) |

### Étanchéité vie privée & production
- Le mode production de Rémy reste **100 % local par défaut** (`REMY_SECOURS_CLOUD=off`) et les conversations privées restent étanches au cloud.
- En mode `hermes` / `custom`, le relais local (`demarrerRelaisStrict`) écoute sur `127.0.0.1` (`modeleLocalChezToi() === true`) et retire les champs non-standard (`chat_template_kwargs`, `reasoning_effort`) qui provoquent des erreurs HTTP 400 sur les passerelles OpenAI strictes.
- `server.js` est lancé avec un environnement nettoyé qui n'hérite jamais des clés de production Motion, Google ou Anthropic.

## Commandes utiles

```powershell
# Lancer les 3 scénarios empiriques en mode mock (rapide et reproductible)
node scripts/simulation/lancer-labo.mjs --scenario tous

# Lancer un seul scénario et écrire le rapport Markdown
node scripts/simulation/lancer-labo.mjs --scenario entrepreneur --taches 180 --rapport rapport-entrepreneur.md

# Démarrer le labo en mode serveur interactif sur le port 3099 (pour les agents personas Néon en Vague 2)
node scripts/simulation/lancer-labo.mjs --serveur-seul --port 3099 --cerveau mock

# Même chose branché sur la passerelle Hermès locale (clé passée en variable d'environnement, jamais écrite sur disque)
$env:HERMES_API_KEY = "<ta-cle>"
node scripts/simulation/lancer-labo.mjs --serveur-seul --port 3099 --cerveau hermes

# Test de fumée final contre les deux DGX Sparks (base jetable, sans jamais lire remy.env)
node --env-file="$env:USERPROFILE\.remy\remy.env" scripts/simulation/smoke-sparks.mjs

# Suite de tests automatisés du harnais et des 3 scénarios
node --env-file=test/test.env --test "test/simulation/*.test.mjs"
```

## Scénarios inclus
1. **`scenario-entrepreneur.mjs`** : 4 domaines simultanés (*SaaS Atelier*, *EP Studio*, *Coupé Vintage* avec `libreA` + blocages, *Proches & Bonheur*), 150+ tâches, retard de 45 min, RDV imprévu, routine manquée, mesure de stabilité et `undo`.
2. **`scenario-chaos-surcharge.mjs`** : 30 captures vocales brutes (6 listes de courses, 15 idées business à 1h du matin vers l'Incubateur, 5 rappels flous, 4 tâches sans durée), chaîne de blocages inter-projets, échéance ferme à 130 % de charge (`/api/plan/soulager` + menaces), coupure réseau simulée et reprise.
3. **`scenario-coevolution-3semaines.mjs`** : 21 jours simulés en horloge virtuelle — briefings matin, bilans soir avec chute d'énergie sur 4 jours (protection récupération), 3 revues du dimanche, hausse d'autonomie et `undo` en chaîne.
