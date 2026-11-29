# Installer claude-remote

**Français** · [English](installation.en.md)

claude-remote s'installe seul, sans autre outil que ceux listés ici. Trois types de machines :

| Machine | Ce qu'elle fait | Comment l'installer |
|---|---|---|
| **Poste** (client) | Sert l'interface dans ton navigateur, garde la base et la clé SSH de l'app, joint les serveurs | [À la main](#1-le-poste), Linux, macOS ou Windows |
| **Serveur** | Relais de son cluster : joint ses nœuds, garde la configuration Claude Code du cluster | [Depuis l'interface](#2-un-serveur), ou [par le script](#installer-à-la-main-par-le-script), sur l'hôte ou en conteneur |
| **Nœud** | Machine du cluster, jointe à travers son serveur | [Depuis l'interface](#3-un-nœud), comme un serveur ; facultatif |

Chaque machine où Claude doit tourner a besoin de **Claude Code connecté avec ton abonnement**. L'app ne lit,
ne garde et ne transmet jamais ces identifiants, et refuse de démarrer si `ANTHROPIC_API_KEY` ou
`ANTHROPIC_AUTH_TOKEN` est défini (Claude Code facturerait l'API au lieu de l'abonnement).

Pour vérifier une installation de bout en bout, sur de vraies machines : [la recette de A à Z](recette.md).

---

## 1. Le poste

### Ce qu'il faut

- Git et OpenSSH (`ssh` est fourni avec Windows 10 et plus).
- [uv](https://docs.astral.sh/uv/getting-started/installation/), qui fournit Python 3.12.
- [Node.js 22](https://nodejs.org/) et npm.
- [Claude Code](https://docs.claude.com/en/docs/claude-code/setup), connecté une fois : `claude`, puis `/login`.

| Système | Installer les prérequis |
|---|---|
| Windows | `winget install Git.Git astral-sh.uv OpenJS.NodeJS.LTS` (Node 22 ou plus) ; `ssh` est déjà là |
| macOS | `brew install git uv node@22` |
| Linux | `git` et `curl` par les paquets, `curl -LsSf https://astral.sh/uv/install.sh \| sh`, Node.js 22 |

Claude Code : `npm install -g @anthropic-ai/claude-code`, puis `claude` et `/login` avec ton abonnement.

### Installer et lancer

Linux et macOS :

```bash
git clone https://github.com/Alkatrazz24/claude-remote && cd claude-remote
cd web && npm ci && npm run build && cd ../server
uv run claude-remote serve --contact poste
```

Windows (PowerShell) : une commande par ligne, et `npm.cmd` au lieu de `npm` si la politique d'exécution bloque
les scripts (ou `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`).

```powershell
git clone https://github.com/Alkatrazz24/claude-remote
cd claude-remote\web
npm.cmd ci
npm.cmd run build
cd ..\server
uv run claude-remote serve --contact poste
```

Ouvre **http://127.0.0.1:8790**. Le serveur n'écoute que sur ton poste ; sans mot de passe, il n'accepte que
les adresses de la boucle locale, et refuse les WebSockets ouverts par d'autres sites.

`--contact poste` donne son nom au poste dans l'interface (au premier lancement seulement). La base
`claude-remote.db` et la clé SSH de l'app (`cle_ssh`, `cle_ssh.pub`) sont créées à côté, dans `server/` (autre
endroit : `--db`). Les deux sont ignorées par Git.

### Mettre à jour

```bash
git pull
cd web && npm ci && npm run build && cd ../server
uv run claude-remote serve --contact poste
```

### Options utiles

| Option | Rôle |
|---|---|
| `--db <fichier>` | la base (et, à côté, la clé de l'app) ; variable `CLAUDE_REMOTE_DB` |
| `--port <n>` | port de l'interface (8790) |
| `--ssh "ssh -i ~/.ssh/ma_cle"` | la commande ssh vers les machines, si tu veux une autre clé que celle de l'app |
| `--relay id=utilisateur@hôte[,via=utilisateur@serveur]` | déclarer une machine au démarrage, sans passer par l'interface |
| `--host 0.0.0.0` | écouter sur le réseau : `CLAUDE_REMOTE_TOKEN` (le mot de passe de l'interface) devient obligatoire |
| `--fake` | démo avec un faux Claude et des machines inventées : rien n'est envoyé à Anthropic |

---

## 2. Un serveur

Le serveur est une machine Linux joignable en SSH depuis le poste. Tout se fait depuis l'interface, écran
**Machines** → **Ajouter une machine** → **Serveur** :

1. **La machine** : son nom et son accès SSH (`root@serveur-a`, ou `admin@serveur-a:2222`).
2. **La clé SSH** : le mot de passe de la machine, une seule fois, pour poser la clé publique de l'app dans
   `~/.ssh/authorized_keys`. Il n'est jamais gardé. Tu peux aussi copier la clé publique toi-même (bouton
   « Copier la clé ») et passer cette étape.
3. **Vérification** : l'app se connecte avec sa clé et regarde ce qui est installé.
4. **Installation** : claude-remote en mode relais, **sur l'hôte** ou **en conteneur**, dans le dossier de ton
   choix (`/opt/claude-remote` par défaut). La sortie s'affiche en direct.

Puis, sur la ligne du serveur : **Se connecter** ouvre `claude auth login` dans un terminal de l'interface (ouvre
le lien, connecte-toi, colle le code). La colonne « Claude Code » dit ensuite s'il est installé et connecté.
S'il manque, **Installer Claude Code** lance son installateur officiel.

### Sur l'hôte ou en conteneur

| | Sur l'hôte | En conteneur |
|---|---|---|
| Ce qui est installé | uv, Node.js 22, claude-remote dans `/opt/claude-remote`, la commande `claude-remote` | le moteur de conteneurs suffit (Podman, ou Docker s'il est là) ; l'image `ghcr.io/alkatrazz24/claude-remote:main` |
| Ce que voit Claude | toute la machine, à travers le garde-fou | le conteneur, le réseau de l'hôte et les clés SSH du compte (en lecture seule) |
| Identifiants Claude | `~/.claude` du compte | un volume `claude-remote-claude` |
| Agents, skills, `CLAUDE.md` | `~/.claude` du compte | sur l'hôte, montés dans le conteneur |

L'installation sans interaction (bouton **Installer**, ou plusieurs machines cochées puis **Installer sur N**)
demande une connexion en root, ou `sudo` sans mot de passe. Sinon, le bouton **Terminal** ouvre un shell sur la
machine pour la faire à la main.

### Installer à la main, par le script

En root, sur la machine :

```bash
# Serveur ou nœud piloté par SSH (la commande seule, sans interface ni service)
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash -s -- --relais

# La même chose, dans l'image (Podman ou Docker)
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash -s -- --relais --conteneur
```

Puis Claude Code, une fois : `claude` puis `/login` (en conteneur : `podman exec -it claude-remote claude`).

| Option du script | Rôle |
|---|---|
| `--relais` | machine pilotée par SSH : la commande `claude-remote` seule, sans interface ni service |
| `--conteneur` | avec `--relais` : dans l'image, au lieu de l'hôte |
| `--dossier <chemin>` | autre dossier que `/opt/claude-remote` |
| `--ref <commit>` | une version précise (branche, étiquette ou commit) |
| `--host`, `--port` | adresse et port de l'interface (sans `--relais`) |
| `--sans-service` | construire seulement, sans service systemd |
| `--desinstaller` | retirer le service (la base et le code restent) |

Relancer le script met à jour l'installation.

---

## 3. Un nœud

Un nœud est rattaché à un serveur, et joint **à travers lui** (comme `ssh -J`) : il n'a pas besoin d'être
joignable depuis le poste. Écran **Machines** → **Ajouter une machine** → **Nœud**, puis choisis son serveur.
Les étapes sont celles du serveur ; la clé de l'app se pose en passant par le serveur.

Installer quelque chose sur un nœud est **facultatif** : par défaut, une session « sur un nœud » tourne sur son
serveur, qui agit sur le nœud par SSH. Le serveur doit alors joindre ses nœuds avec ses propres clés. Pour faire
tourner Claude sur le nœud lui-même (au choix, à l'ouverture d'une session), installe-y claude-remote et Claude
Code comme sur un serveur.

---

## Un serveur avec sa propre interface

Si tu préfères ouvrir l'interface d'un serveur plutôt que celle du poste (un seul cluster, ou une machine qui
reste allumée), installe-le en mode service :

```bash
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash
```

Le script installe uv et Node.js 22 s'ils manquent, clone le dépôt dans `/opt/claude-remote`, construit
l'interface et le serveur, crée le mot de passe de l'interface dans `/etc/claude-remote/env` (0600) et lance le
service `claude-remote`, qui n'écoute que sur la machine elle-même. Depuis ton poste :

```bash
ssh -L 8790:127.0.0.1:8790 root@serveur-a
# puis http://127.0.0.1:8790 ; mot de passe : sudo grep CLAUDE_REMOTE_TOKEN /etc/claude-remote/env
```

Connecte ensuite Claude Code : écran Machines, **Tester** puis **Se connecter** sur la ligne du serveur, ou en
root `claude` puis `/login`.

### En conteneur

L'image est construite depuis le `Containerfile` et publiée sur `ghcr.io/alkatrazz24/claude-remote:main` :

```bash
podman run -d --name claude-remote -p 127.0.0.1:8790:8790 \
  -v claude-remote-claude:/root/.claude -v claude-remote-data:/data \
  -e CLAUDE_REMOTE_TOKEN="$(openssl rand -hex 24)" ghcr.io/alkatrazz24/claude-remote:main
podman exec -it claude-remote claude                      # puis /login, une seule fois
podman exec claude-remote printenv CLAUDE_REMOTE_TOKEN    # mot de passe de l'interface
```

En service systemd : [`deploy/claude-remote.container`](../deploy/claude-remote.container) (Podman Quadlet),
mot de passe dans `/etc/claude-remote/env`. Dans un conteneur, Claude Code n'agit que sur le conteneur : pour
piloter des machines (l'hôte compris), déclare-les dans l'écran Machines avec une clé SSH montée sur `/root/.ssh`.

---

## Plusieurs serveurs déjà installés (mode client)

Si chaque cluster a déjà son propre claude-remote en mode service, le mode client les regroupe sur ton poste. Il
n'a ni base ni session à lui : il ouvre un tunnel SSH vers chaque serveur (avec tes clés et ton `~/.ssh/config`),
le rouvre s'il tombe, et affiche leurs interfaces.

```bash
cd web && npm ci && npm run build && cd ../server
uv run claude-remote client --serveur cluster-a=root@serveur-a --serveur cluster-b=admin@serveur-b
# puis http://127.0.0.1:8780 : l'écran « Serveurs »
```

Un serveur déjà joignable en direct (réseau privé, VPN) s'écrit `cluster-c=http://serveur-c:8790`. Chaque
serveur garde ses sessions, son garde-fou et son mot de passe, que le navigateur retient séparément.

---

## Désinstaller

- **Poste** : arrête `claude-remote serve` et supprime le clone (la base et la clé de l'app sont dedans).
- **Serveur ou nœud, sur l'hôte** : `sudo /opt/claude-remote/scripts/installer.sh --desinstaller`, puis
  `rm -rf /opt/claude-remote /var/lib/claude-remote /etc/claude-remote`.
- **En conteneur** : `podman rm -f claude-remote` (ou `docker`), puis `podman volume rm claude-remote-claude
  claude-remote-data` pour effacer aussi les identifiants et la base.
- La clé de l'app reste dans `~/.ssh/authorized_keys` des machines : retire-la depuis Paramètres › Sécurité ›
  Clés SSH, ou à la main.

Pour repartir vraiment de zéro (commandes posées dans `/usr/local/bin`, image, volumes) : la partie
« Repartir de zéro » de [la recette](recette.md#0-repartir-de-zéro).
