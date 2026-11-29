# claude-remote

Lance et suit des sessions **Claude Code** sur les machines d'un cluster, depuis une interface web,
avec **ton propre abonnement Claude** (aucune clé d'API).

- Une **session principale** (l'orchestrateur) répartit le travail en **sous-sessions** sur la bonne
  machine ; tu acceptes chaque lancement.
- La session **Claude Remote** ne s'occupe que de l'app elle-même : elle tourne dans le dépôt de claude-remote,
  avec son CLAUDE.md et ses skills (graphify, ponytail), et répond à tes questions sur l'app.
- Les **forks** copient l'historique d'une session pour essayer une autre piste sans toucher l'originale.
- L'**arbre des sessions** montre, en direct, qui a lancé quoi, où, et où en est chaque branche.

## Contenu

| Dossier | Rôle |
|---|---|
| [`server/`](server/README.md) | Serveur Python : API, base SQLite, pilotage de Claude Code (Claude Agent SDK), faux Claude pour les tests |
| [`web/`](web/README.md) | Interface React + TypeScript, servie par le serveur une fois construite |

## Installer sur une machine (Linux avec systemd)

Une commande, en root, sur la machine qui servira l'interface :

```bash
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash
```

Le script installe uv (qui fournit Python 3.12) et Node.js 22 s'ils manquent, clone le dépôt dans
`/opt/claude-remote`, construit l'interface et le serveur, crée le mot de passe de l'interface dans
`/etc/claude-remote/env` (0600) et lance le service `claude-remote`. Le relancer met à jour l'installation.
Options : `--ref <commit>`, `--host`, `--port`, `--sans-service`, `--desinstaller` (voir `--help`).

Seule étape restante, une fois : connecter Claude Code avec ton abonnement. Depuis l'interface : écran Machines,
« Tester » puis « Se connecter » sur la ligne du serveur (`claude auth login` dans un terminal de l'interface :
ouvre le lien, connecte-toi, colle le code). Ou à la main, en root : `claude` puis `/login`. Ni le script ni
l'app ne lisent jamais ces identifiants.

Par défaut, l'interface n'écoute que sur la machine elle-même. Depuis ton poste :

```bash
ssh -L 8790:127.0.0.1:8790 root@<machine>
# puis http://127.0.0.1:8790, mot de passe : sudo grep CLAUDE_REMOTE_TOKEN /etc/claude-remote/env
```

## Ou en conteneur (Podman, Docker)

L'image est publiée sur `ghcr.io/alkatrazz24/claude-remote:main` (construite depuis le `Containerfile`) :

```bash
podman run -d --name claude-remote -p 127.0.0.1:8790:8790 \
  -v claude-remote-claude:/root/.claude -v claude-remote-data:/data \
  -e CLAUDE_REMOTE_TOKEN="$(openssl rand -hex 24)" ghcr.io/alkatrazz24/claude-remote:main
podman exec -it claude-remote claude          # puis /login, une seule fois
podman exec claude-remote printenv CLAUDE_REMOTE_TOKEN   # mot de passe de l'interface
```

En service systemd : `deploy/claude-remote.container` (Podman Quadlet), mot de passe dans `/etc/claude-remote/env`.

Dans un conteneur, Claude Code n'agit **que sur le conteneur**. Pour piloter des machines (l'hôte compris),
déclare-les en relais SSH : `claude-remote` et Claude Code installés sur chaque machine (le script
ci-dessus), une clé SSH dans le conteneur (volume sur `/root/.ssh`), puis `--relay`. Pour piloter une seule machine directement,
préfère le script d'installation.

## Ton poste comme nœud de contact (plusieurs clusters)

Trois types de machines : le **client** (le navigateur), le **nœud de contact** (là où tourne
`claude-remote serve` et la session principale) et les **nœuds** qu'il pilote par SSH, appelés **relais**.
Pour piloter plusieurs clusters sur des réseaux qui ne se voient pas, fais de ton poste le nœud de contact :
la session principale tourne sur ton poste, et chaque sous-session part sur la machine choisie.

1. Sur chaque machine à piloter : claude-remote et Claude Code connecté avec ton abonnement. Le plus simple :
   bouton **Installer** de l'écran Machines (après « Poser la clé ») ; il lance dans le terminal de secours
   `scripts/installer.sh --relais` (la commande seule, sans interface ni service), puis « Tester » et
   « Se connecter ». La colonne Claude Code dit pour chaque machine s'il est installé et connecté ; s'il manque,
   « Installer Claude Code » lance son installateur officiel. À la main : `curl -fsSL …/scripts/installer.sh | sudo bash -s -- --relais`.
   **En conteneur** fait de même avec l'image (Podman, ou Docker s'il est là ; `--relais --conteneur`) : la
   machine n'a besoin que du moteur de conteneurs, et Claude n'y voit que le conteneur, le réseau de l'hôte et
   les clés SSH du compte (en lecture seule). Le paquet `ghcr.io/alkatrazz24/claude-remote` doit être public.
   Pour plusieurs machines d'un coup : coche-les (ou « tout sélectionner » dans un cluster), choisis sur l'hôte
   ou en conteneur et le répertoire (`/opt/claude-remote` par défaut), puis « Installer sur N ». Cette
   installation groupée ne pose pas de question : connexion en root, ou sudo sans mot de passe.
2. Sur ton poste : Claude Code connecté (`claude` puis `/login`), puis le serveur avec la liste des relais.
   Un nœud que ton poste ne joint pas directement passe en rebond par le serveur de son cluster (`via=`,
   l'équivalent de `ssh -J`).

```bash
cd web && npm ci && npm run build && cd ../server
uv run claude-remote serve --contact poste --ssh "ssh -i ~/.ssh/ma_cle" \
  --relay cluster-a=root@10.0.0.1 \
  --relay gpu-1=root@10.0.0.61,via=root@10.0.0.1 \
  --relay cluster-b=root@10.1.0.1
# puis http://127.0.0.1:8790
```

Sous Windows (PowerShell), une commande par ligne, `npm.cmd` si les scripts sont bloqués, et le chemin de
la clé écrit tel quel (`--ssh "ssh -i $HOME\.ssh\ma_cle"`).

Plutôt que `--relay`, tu peux tout faire depuis le navigateur, écran **Machines** : ajouter un serveur ou
un nœud, **poser la clé** de l'app avec le mot de passe de la machine (une seule fois, jamais gardé),
**tester** la connexion, et ouvrir un **terminal** de secours sur la machine (un shell par SSH, avec la
clé de l'app ; le garde-fou de Claude ne s'y applique pas).

Une session sur un **nœud** tourne par défaut sur **son serveur**, qui agit sur le nœud par SSH (le serveur doit
donc joindre ses nœuds avec ses propres clés) ; à l'ouverture, tu peux choisir de faire tourner Claude sur le
nœud lui-même, s'il y est installé.

Chaque serveur (et chaque nœud) garde ses propres **agents, skills et documentation** Claude Code, dans le
`~/.claude` du compte SSH : `agents/<nom>.md`, `skills/<nom>/SKILL.md` et `CLAUDE.md`. L'app les lit et les
écrit par SFTP avec sa clé (`/api/machines/<id>/atelier`), sans jamais toucher aux identifiants Claude rangés
à côté. Pour faire enrichir un agent par le Claude du serveur lui-même (« ajoute les VLAN du cluster à l'agent
réseau »), `/api/machines/<id>/atelier/demande` ouvre une session sur ce serveur ; son écriture passe par le
garde-fou, et la demande d'accord montre le changement. En conteneur, ces trois éléments restent sur l'hôte,
montés dans le conteneur.

Chaque session charge l'atelier de la machine où tourne Claude : ses agents (option `agents` du SDK), ses
skills (présentées comme un plugin local le temps du tour), ses plugins installés par `claude plugin install`
(Ponytail, plugins officiels…) et son `CLAUDE.md` (ajouté au prompt système). Aucun
réglage du disque n'est lu (`setting_sources=[]`), donc ni hook ni règle d'autorisation ne contourne le
garde-fou. À l'ouverture, une session peut aussi choisir son modèle, son effort, des consignes en plus, ou
se passer de l'atelier (`reglages`). Une sous-session reprend le modèle et l'effort de l'orchestrateur.
L'arbre (`/api/sessions/tree`) montre, pour chaque session, les sous-agents lancés, les skills utilisées,
le nombre d'appels d'outils et les demandes d'accord en attente. `POST /api/principal` met en place la
session principale sur le nœud de contact (ou renvoie celle déjà ouverte) : elle fait le point sur les
machines et les sessions, puis confie chaque tâche à une sous-session que tu valides. `POST /api/app` ouvre de
même la session « Claude Remote », dans le dépôt de claude-remote, avec son CLAUDE.md et ses skills.

Pour savoir ce qui tourne sur un serveur ou un nœud, `/api/machines/<id>/services` lit en lecture seule, par
SSH, ses services systemd (actifs, arrêtés, en échec, installés), ses conteneurs (Podman, Docker) et ses ports
en écoute. Les services courants (Grafana, Prometheus, Node exporter, Slurm, NFS…) sont repérés par leur nom.

Le serveur relève aussi chaque serveur et nœud toutes les minutes, en lecture seule et en une seule commande
SSH : système, CPU, mémoire, disques, interfaces, ports, GPU (nvidia-smi), mises à jour en attente,
redémarrage requis, services en échec et versions des logiciels courants. Le poste n'est pas relevé.

- `/api/etats` : le dernier état de chaque machine ; `/api/machines/<id>/systeme` la relit tout de suite.
- `/api/machines/<id>/mesures?periode=1h|24h|7j` : l'historique CPU, mémoire, disque et réseau (8 jours gardés).
- `/api/alertes` : machine injoignable, service en échec, disque à 85 % ou plus, mises à jour de sécurité,
  redémarrage requis. `POST /api/alertes/<id>/sourdine` les fait taire quelques heures.
- `/api/machines/<id>/journaux?unite=…` : les dernières lignes de journalctl.
- Actions, notées dans `/api/journal` avec leur sortie et diffusées en direct : démarrer, arrêter ou
  redémarrer un service (`POST …/services/<nom>/<action>`) ou un conteneur, redémarrer la machine (tout de suite
  ou à une heure), installer les mises à jour (toutes ou de sécurité seulement). Les noms sont vérifiés avant
  d'être passés à la machine.

Chaque serveur a son **équipe Claude** : une session dédiée par domaine (réseau, logiciels, monitoring,
stockage, graphe), qui garde d'une fois sur l'autre ses skills, le contexte que tu lui donnes et sa mémoire.
`GET /api/equipe` les liste, `PUT /api/equipe/<serveur>/<domaine>` règle skills, contexte et mémoire, et
`POST /api/equipe/<serveur>/<domaine>/ouvrir` ouvre la session dédiée (ou reprend celle qui l'est) avec, dans
ses consignes, le dernier relevé des machines du cluster.

L'onglet **Graphe** d'un cluster dessine, depuis le dernier relevé, ses machines, les services en écoute ou en
échec, les logiciels et les skills de l'équipe. Il surligne ce qui casse si un élément tombe, le chemin entre
deux éléments et ce qui est en panne. Le Claude Graphe tient sur le serveur le graphe graphify du cluster
(configs et documentation comprises) et répond aux questions de dépendances.

`POST /api/sessions/<id>/clore` clôt une session avec un compte rendu : ses sous-sessions encore ouvertes sont
closes aussi ou rattachées à sa parente, ses propositions en attente refusées, et le compte rendu peut entrer
dans la mémoire d'un Claude dédié. `POST /api/sessions/<id>/review` lance une review ponytail : un fork qui
relit tout ce que la session a fait, sans rien modifier, et rend une remarque par ligne.

Chaque relais garde son garde-fou ; ses demandes d'accord s'affichent sur ton poste. Toutes les sessions,
de toutes les machines, sont dans le même arbre.

## Plusieurs serveurs depuis ton poste (mode client)

Si chaque cluster a déjà son propre nœud de contact, le mode client les regroupe sur ton poste, sans
session à lui : il n'affiche que leurs interfaces.


```bash
git clone https://github.com/Alkatrazz24/claude-remote && cd claude-remote
cd web && npm ci && npm run build && cd ../server
uv run claude-remote client --serveur cluster-a=root@10.0.0.1 --serveur cluster-b=admin@cluster-b.example
# puis http://127.0.0.1:8780 : l'écran « Serveurs »
```

Sous Windows (PowerShell), une commande par ligne :

```powershell
git clone https://github.com/Alkatrazz24/claude-remote
cd claude-remote\web
npm ci
npm run build
cd ..\server
uv run claude-remote client --serveur cluster-a=root@10.0.0.1 --ssh "ssh -i $HOME\.ssh\ma_cle"
```

L'écran « Serveurs » montre chaque serveur, son état (connecté, connexion, injoignable avec la raison),
ses machines et ses sessions. « Ouvrir » passe sur l'interface de ce serveur (`/s/cluster-a/`), et
« ← Tous les serveurs » ramène à la liste.

Le client ouvre lui-même un tunnel SSH vers chaque serveur, avec tes clés et ton `~/.ssh/config`, et le
rouvre s'il tombe. Il marche sous Linux, macOS et Windows (`ssh` est fourni avec Windows 10 et plus). Un
serveur déjà joignable en direct (réseau privé, Tailscale) s'écrit `cluster-c=http://10.1.0.5:8790`.
`/client/serveurs` donne l'état de chacun.

Le client ne garde rien. Chaque serveur garde ses sessions, son garde-fou et ses demandes d'accord, et
chacun a son propre mot de passe, que le navigateur retient séparément. Le client n'écoute que sur ton
poste.

## Tester une installation de A à Z

[`docs/recette.md`](docs/recette.md) : la recette complète, à dérouler sur de vraies machines (ou des VM
neuves), du poste au nœud, avec le résultat attendu à chaque étape.

## Essayer en local (faux Claude, rien n'est envoyé à Anthropic)

```bash
(cd web && npm ci && npm run build)
cd server && uv run claude-remote serve --fake      # http://127.0.0.1:8790
```
