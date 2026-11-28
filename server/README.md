# claude-remote — serveur

Lance et suit des sessions Claude Code sur les machines du cluster, avec ton propre abonnement Claude.

**État : jalon 3.** API, base SQLite, arbre des sessions (principale, sous-sessions, forks,
indépendantes), flux en direct par WebSocket, un **faux Claude** pour les tests, l'**exécuteur réel**
qui pilote Claude Code avec le Claude Agent SDK, et l'**interface web** (`../web`), servie par ce même
serveur une fois construite.

Les **relais** arrivent au jalon 6 : d'ici là, une session sur un relais s'arrête avec une
erreur claire au lieu de tourner sur le nœud de contact. En démo (`--fake`), un relais `worker-1` est simulé.

Pour l'instant l'exécuteur réel n'autorise que les outils de **lecture** (`Read`, `Glob`, `Grep`,
`TodoWrite`). Bash, l'écriture de fichiers et le reste sont refusés avec une explication, jusqu'aux
demandes d'accord et au garde-fou du jalon 5. Le refus passe par un hook `PreToolUse`, appelé avant toute
décision de Claude Code (qui accepte seul certaines commandes Bash jugées sans risque).

## Compte Claude : abonnement uniquement

- Claude Code utilise le compte connecté sur la machine (`claude` puis `/login`). L'app ne lit, ne copie
  et ne transmet jamais ces identifiants.
- Si `ANTHROPIC_API_KEY` ou `ANTHROPIC_AUTH_TOKEN` est défini, le serveur **refuse de démarrer** : Claude
  Code facturerait l'API au lieu de l'abonnement.
- Les réglages du disque (`~/.claude/settings.json`, `.claude/` du dossier) ne sont pas chargés : aucune
  règle « allow » ni hook ne peut contourner le contrôle de claude-remote.

## Développer

```bash
cd claude-remote/server
uv sync                       # dépendances (crée .venv)
uv run pytest                 # tests (faux Claude : rien n'est envoyé à Anthropic)
uv run ruff check . && uv run ruff format --check .
uv run mypy
```

## Essai réel (à la main, sur le nœud de contact)

Consomme quelques messages courts de l'abonnement ; ne modifie rien sur la machine.

```bash
cd claude-remote/server && uv sync
uv run claude-remote smoke --cwd /root
```

Il vérifie : un premier tour, la reprise de la même session, un fork (nouvelle session, l'origine
intacte), et que Bash (même un simple `ls`) et l'écriture sont bien refusés.

## Lancer en local (démo, faux Claude)

```bash
(cd ../web && npm ci && npm run build)                   # l'interface, une fois
uv run claude-remote serve --fake --db /tmp/cr.db        # http://127.0.0.1:8790 (API : /docs)
uv run claude-remote serve --db /tmp/cr.db               # avec le vrai Claude Code de la machine
```

Le serveur sert `../web/dist` à la racine (autre dossier : `--web` ou `CLAUDE_REMOTE_WEB`).

Sur le réseau, un mot de passe est obligatoire :
`CLAUDE_REMOTE_TOKEN=… uv run claude-remote serve --fake --host 0.0.0.0`.
Les appels API passent `Authorization: Bearer <mot de passe>` ; le WebSocket `/ws?t=<mot de passe>`.

## API

| Méthode | Chemin | Rôle |
|---|---|---|
| GET | `/api/health` | état du serveur (sans mot de passe) |
| GET / POST | `/api/machines` | machines où Claude Code tourne |
| GET | `/api/sessions` · `/api/sessions/tree` | sessions, à plat ou en arbre |
| POST | `/api/sessions` | démarrer une session (`principal`, `sub`, `fork`, `independent`) |
| GET | `/api/sessions/{id}` · `/api/sessions/{id}/events?after=N` | une session, son historique |
| POST | `/api/sessions/{id}/messages` | envoyer un message |
| POST | `/api/sessions/{id}/fork` | forker (historique copié, session d'origine intacte) |
| WS | `/ws` | sessions et événements en direct |

## Règles de l'arbre

- Une seule session **principale** ouverte à la fois, sans parent.
- Une **sous-session** a un parent ; contexte neuf ; elle peut tourner sur une autre machine.
- Un **fork** a un parent qui a déjà fini au moins un tour ; il reste sur la machine du parent
  (l'historique vit là-bas) et ne modifie jamais la session d'origine.
- Une session **indépendante** n'a pas de parent.
- Les modes d'autorisation proposés sont `default`, `plan` et `acceptEdits` : contourner les
  autorisations n'est jamais possible depuis l'app.
