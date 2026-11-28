# CLAUDE.md

claude-remote : interface web + serveur qui pilotent Claude Code sur les machines d'un cluster, avec
l'abonnement Claude de la personne (jamais de clé d'API). Textes, commentaires et commits en français.

## Commandes

```bash
cd server && uv sync
uv run pytest -q                                   # tests (faux Claude)
uv run ruff check . && uv run ruff format --check . && uv run mypy

cd web && npm ci
npm run lint && npm run typecheck && npm test      # ESLint, TypeScript, Vitest
npm run build && npm run e2e                       # Playwright contre `serve --fake`
```

## Règles

- Rien n'est envoyé à Anthropic dans les tests : utiliser `FakeRunner` / `demo_runner`.
- Le serveur refuse de démarrer si `ANTHROPIC_API_KEY` ou `ANTHROPIC_AUTH_TOKEN` est défini.
- L'app ne lit, ne stocke ni ne transmet jamais les identifiants Claude.
- Chaque outil passe par le garde-fou (`server/src/claude_remote/guard.py`) via le hook `PreToolUse` : lecture
  libre, accord demandé pour ce qui modifie, refus sans appel pour l'irréversible. Ajouter un test à
  `tests/test_guard.py` pour toute règle modifiée.
- Une PR par jalon ; la personne teste et fusionne.

## Skills et plugins Claude Code du dépôt

Installés au niveau du projet (`.claude/`), proposés à l'ouverture du dépôt dans Claude Code :

- **find-skills** (`.claude/skills/find-skills/`, source `vercel-labs/skills`, verrouillé dans `skills-lock.json`) :
  aide à trouver et installer d'autres skills (`npx skills find <mots-clés>`). Mise à jour : `npx skills update`.
- **ponytail** (plugin, marché `DietrichGebert/ponytail` épinglé sur `v5.3.3`) : pousse vers la solution la plus
  simple qui marche, sans couper validation, sécurité ni tests. Commandes `/ponytail-review`, `/ponytail-audit`.
  Ses crochets demandent `node` dans le `PATH`. Le webhook du plugin reste vide : rien ne sort de la machine.
- **graphify** (`.claude/skills/graphify/`, paquet PyPI `graphifyy` 0.9.122) : graphe de connaissances du code
  dans `graphify-out/` (ignoré par git). Installer l'outil une fois : `uv tool install graphifyy==0.9.122`,
  puis `/graphify .` dans Claude Code. Sans l'outil installé, ses crochets ne font rien.

Règles graphify :
- Quand `graphify-out/graph.json` existe, lancer `graphify query "<question>"` avant la première recherche ou
  lecture de fichier source pour une question sur le code, et mettre cette règle dans chaque consigne de
  sous-agent qui explore le code. Ne lire les fichiers que pour les lignes que le graphe a localisées.
  `graphify path "<A>" "<B>"` pour les relations, `graphify explain "<concept>"` pour un concept précis.
- Lire `graphify-out/GRAPH_REPORT.md` seulement pour une revue d'architecture large.
- Après une modification du code, lancer `graphify update .` (analyse syntaxique seule, aucun appel d'API).
