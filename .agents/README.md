# Modules Antigravity du projet

Tout ce qui vit dans ce dossier (ainsi que `AGENTS.md` à la racine) est chargé automatiquement par Antigravity à l'ouverture du dépôt :

- `AGENTS.md` (racine) — inclut directement `CLAUDE.md` comme source unique des règles du projet.
- `skills.json` — réutilise les savoir-faire de `.claude/skills/` sans dupliquer leurs fichiers.
- `skills/ui-ux-pro-max/SKILL.md` — adaptation des chemins de `ui-ux-pro-max` pour Antigravity (les tables CSV et scripts Python restent dans `.claude/skills/ui-ux-pro-max/`).
- `agents/` — les cinq sous-agents spécialisés convertis au format natif d'Antigravity (`code-reviewer`, `security-reviewer`, `silent-failure-hunter`, `code-simplifier`, `build-error-resolver`).
