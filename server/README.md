# claude-remote — serveur

Lance et suit des sessions Claude Code sur les machines du cluster, avec ton propre abonnement Claude.

API, base SQLite, arbre des sessions (principale, sous-sessions, forks, indépendantes), flux en direct par
WebSocket, un **faux Claude** pour les tests, l'**exécuteur réel** qui pilote Claude Code avec le Claude Agent SDK,
l'accès SSH aux machines (clés, terminal, atelier), la supervision, et l'**interface web** (`../web`), servie par ce
même serveur une fois construite. Chaque outil passe par un **garde-fou** avec demandes d'accord.

Présentation du produit : [README](../README.md). Installation : [docs/installation.md](../docs/installation.md).

## Relais

Une machine **relais** fait tourner Claude Code, pilotée depuis le nœud de contact par SSH : le serveur
lance `ssh -T <cible> claude-remote relay` au premier tour et garde ce canal ouvert. Aucun port n'est
ouvert sur le relais ; les messages passent en JSON, une ligne par message, sur l'entrée et la sortie
de cette commande (voir `src/claude_remote/relay.py`). Le garde-fou tourne sur le relais ; ses demandes
d'accord s'affichent dans l'interface comme les autres.

Pour ajouter un relais :

1. Sur le relais : installer claude-remote (la commande `claude-remote` doit être dans le `PATH` de la
   connexion SSH) et Claude Code, puis s'y connecter une fois (`claude` puis `/login`).
2. Sur le nœud de contact : une clé SSH qui ouvre le relais sans mot de passe (`BatchMode=yes`).
3. Déclarer le relais : `claude-remote serve --relay worker-1=root@worker-1` (répétable), ou
   `POST /api/machines`. Un nœud joint en rebond par une autre machine (`ssh -J`) :
   `--relay gpu-1=root@gpu-1,via=root@serveur-a`, ou `ssh_via` dans l'API. Une autre clé que celle par
   défaut : `--ssh "ssh -i ~/.ssh/ma_cle"`.

Si le canal tombe, le tour en cours s'arrête en erreur ; le message suivant rouvre le canal et reprend
la même session Claude. En démo (`--fake`), un relais `worker-1` est simulé sur place.

## Mode client (sur le poste)

`claude-remote client` regroupe plusieurs serveurs sur le poste de la personne
(`src/claude_remote/client.py`). Chaque `--serveur id=cible` est soit `utilisateur@hôte` (le client lance
`ssh -N -L 127.0.0.1:<port libre>:127.0.0.1:8790 -- utilisateur@hôte`, en `BatchMode`, et le rouvre s'il
tombe, avec une attente croissante jusqu'à une minute), soit `http://hôte:port` (accès direct).

| Chemin du client | Rôle |
|---|---|
| `/client/serveurs` | état de chaque serveur (`connexion`, `connecte`, `injoignable`), version, mot de passe demandé ou non |
| `/s/{id}/api/…` | l'API de ce serveur, relayée telle quelle (en-tête `Authorization` compris) |
| `/s/{id}/ws` | le flux en direct de ce serveur |
| `/` | l'écran « Serveurs » de l'interface |
| `/s/{id}/` | l'interface, qui parle alors à ce serveur |

Options : `--port` (8780), `--port-distant` (8790), `--ssh` (ex. `"ssh -i ~/.ssh/cle"`, chemins Windows
`C:\…` acceptés), `--web`.
Le client n'a pas de base ni de mot de passe à lui et n'écoute que sur `127.0.0.1`.

## Garde-fou et demandes d'accord

Avant chaque outil, le hook `PreToolUse` demande au garde-fou (`src/claude_remote/guard.py`) :

| Réponse | Quand | Exemples |
|---|---|---|
| passe | lecture seule | `Read`, `Grep`, `cat`, `ls`, `systemctl status`, `kubectl get` |
| attend ton accord | tout ce qui modifie la machine | `dnf install`, `systemctl restart`, `Write`, une commande inconnue |
| refusé sans appel | irréversible, ou identifiants Claude | `mkfs`, `wipefs`, `dd of=/dev/…`, `rm -rf /`, `~/.claude/` (sauf l'atelier) |

L'atelier du compte (`~/.claude/agents/`, `~/.claude/skills/`, `~/.claude/CLAUDE.md`) se lit librement et s'écrit
avec un accord : c'est ce que fait une demande d'atelier. Le reste de `~/.claude` (identifiants, réglages,
historique) reste refusé, même par un détour `..`. Une commande de lecture qui écrirait avec certaines options
(`sort -o`, `sed …e`, `git -c …`, `find -fprint…`, `date -s`, `hostnamectl set-…`, `journalctl --vacuum…`) demande
aussi l'accord.

Une commande Bash ne passe seule que si chacun de ses morceaux (`|`, `;`, `&&`) est connu en lecture
seule, sans redirection vers un fichier. En mode « Accepter les modifications », les écritures dans le
dossier de travail passent seules ; en mode « Planifier », aucune écriture. Une demande d'accord met la
session en « attend ton accord » ; la réponse (`POST /api/approvals/{id}`) débloque ou refuse l'outil, et
tout est noté dans la table `approvals`. Si le serveur redémarre, les demandes en attente sont refusées et
le tour s'arrête en erreur.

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

Consomme quelques messages courts de l'abonnement ; ne modifie rien sur la machine (l'écriture demandée
est refusée automatiquement).

```bash
cd claude-remote/server && uv sync
uv run claude-remote smoke --cwd /root
```

Il vérifie : un premier tour, la reprise de la même session, un fork (nouvelle session, l'origine
intacte), qu'un `ls` passe sans demande, et qu'une écriture attend un accord puis n'a pas lieu une fois refusée.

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

La liste complète, avec les schémas, est servie par le serveur sur `/docs`. Les principales :

| Méthode | Chemin | Rôle |
|---|---|---|
| GET | `/api/health` | état du serveur (sans mot de passe) |
| GET / POST / DELETE | `/api/machines` · `/api/machines/{id}` | machines : serveurs, nœuds, relais |
| POST | `/api/machines/{id}/test` · `/api/machines/{id}/cle` | tester la connexion SSH, poser la clé de l'app |
| GET / PUT / DELETE | `/api/cles` · `/api/cles/{nom}` · `/api/machines/{id}/cles` | clé de l'app, banque de clés, clés d'une machine |
| POST | `/api/cles/{nom}/installer` · `/api/cles/{nom}/retirer` | poser ou retirer une clé sur plusieurs machines |
| GET / PUT / DELETE | `/api/machines/{id}/atelier[/{genre}/{nom}]` | agents, skills et `CLAUDE.md` du compte SSH, par SFTP |
| POST | `/api/machines/{id}/atelier/demande` | faire modifier l'atelier par le Claude de la machine (écriture avec accord) |
| GET / PUT / POST | `/api/catalogue…` · `/api/machines/{id}/inventaire` | catalogue de skills, agents et plugins, installation en lot |
| GET | `/api/machines/{id}/services` | services systemd, conteneurs et ports en écoute, en lecture seule |
| GET | `/api/etats` · `/api/machines/{id}/systeme` | dernier relevé de chaque machine, relecture immédiate |
| GET | `/api/machines/{id}/mesures?periode=1h\|24h\|7j` | historique CPU, mémoire, disque, réseau (8 jours gardés) |
| GET / POST | `/api/alertes` · `/api/alertes/{id}/sourdine` | alertes en cours, les faire taire quelques heures |
| GET | `/api/machines/{id}/journaux?unite=…` | dernières lignes de journalctl |
| POST | `/api/machines/{id}/services/{nom}/{action}` (et conteneurs, redémarrage, mises à jour) | actions notées dans `/api/journal` |
| GET / PUT / POST | `/api/equipe` · `/api/equipe/{serveur}/{domaine}[/ouvrir]` | l'équipe Claude d'un serveur : réglages, ouvrir la session dédiée |
| POST | `/api/principal` · `/api/app` | session principale, session « Claude Remote » |
| GET | `/api/sessions` · `/api/sessions/tree` | sessions, à plat ou en arbre |
| POST | `/api/sessions` | démarrer une session (`principal`, `sub`, `fork`, `independent`) |
| GET | `/api/sessions/{id}` · `/api/sessions/{id}/events?after=N` | une session, son historique |
| POST | `/api/sessions/{id}/messages` · `/fork` · `/clore` · `/review` | message, fork, clôture avec compte rendu, review ponytail |
| GET / POST | `/api/approvals` · `/api/approvals/{id}` | demandes d'accord, y répondre |
| WS | `/ws` | sessions et événements en direct |
| WS | `/ws/terminal/{id}` · `/ws/installer/{id}` | terminal de secours, installation en direct |

Le relevé de chaque machine (toutes les minutes, en lecture seule, une seule commande SSH) couvre système, CPU,
mémoire, disques, interfaces, ports, GPU (`nvidia-smi`), mises à jour en attente, redémarrage requis, services en
échec et versions des logiciels courants. Le poste n'est pas relevé. Les noms de services et de conteneurs sont
vérifiés avant d'être passés à la machine.

Un WebSocket ouvert depuis une page n'est accepté que si la page vient de l'interface elle-même (`Origin` égal à
`Host`), et sans mot de passe seules les adresses de la boucle locale sont acceptées
(`src/claude_remote/origine.py`) : un autre site ouvert dans le navigateur n'atteint ni l'API ni les terminaux.

## Règles de l'arbre

- Une seule session **principale** ouverte à la fois, sans parent.
- Une **sous-session** a un parent ; contexte neuf ; elle peut tourner sur une autre machine.
- Un **fork** a un parent qui a déjà fini au moins un tour ; il reste sur la machine du parent
  (l'historique vit là-bas) et ne modifie jamais la session d'origine.
- Une session **indépendante** n'a pas de parent.
- Les modes d'autorisation proposés sont `default`, `plan` et `acceptEdits` : contourner les
  autorisations n'est jamais possible depuis l'app.
