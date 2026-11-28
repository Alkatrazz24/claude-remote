# Recette de A à Z

Un test complet, à la main, sur de vraies machines : on part de zéro, on installe claude-remote sur le
**poste** (client), sur un **serveur** et sur un **nœud** joint à travers ce serveur, puis on vérifie que tout
fonctionne. Chaque étape donne ce qu'il faut faire et ce qu'on doit voir. Coche la case quand le résultat est
le bon ; sinon, note ce que tu vois à la place (message, capture) dans la colonne « Écart » du tableau final.

Compte une à deux heures. Les étapes avec un vrai Claude consomment quelques messages de ton abonnement ;
elles sont signalées par **(abonnement)**.

## Ce qu'il faut

| Rôle | Exemple dans ce document | Ce qu'il faut |
|---|---|---|
| Poste (client et nœud de contact) | `poste` | Windows 10+, Linux ou macOS, un navigateur, `git`, `ssh` |
| Serveur | `serveur-a`, joint en `root@serveur-a` | Linux avec systemd, joignable en SSH depuis le poste |
| Nœud | `noeud-a1`, joint en `root@noeud-a1` | Linux, joignable en SSH **depuis le serveur** (pas forcément depuis le poste) |

Des VM neuves font très bien l'affaire, et elles donnent un vrai point de départ « zéro ». Remplace ces
noms par les tiens. Pour le test « en conteneur », il faut un deuxième nœud (`noeud-a2`) ou
refaire la partie D après avoir désinstallé `noeud-a1`.

Sous Windows : PowerShell, une commande par ligne (pas de `&&`), et `npm.cmd` au lieu de `npm` si la
politique d'exécution bloque les scripts.

---

## 0. Repartir de zéro

Le but : qu'aucune trace d'une installation précédente ne fausse le test. À faire sur chaque machine où
claude-remote a déjà été installé.

**Serveur et nœuds** (en root) :

```bash
# Sur l'hôte
/opt/claude-remote/scripts/installer.sh --desinstaller 2>/dev/null || true
rm -rf /opt/claude-remote /var/lib/claude-remote /etc/claude-remote
# Les commandes posées par l'installateur (liens vers /opt/claude-remote, ou entrées dans le conteneur)
for f in /usr/local/bin/claude-remote /usr/local/bin/claude; do
  if readlink "$f" | grep -q /opt/claude-remote || grep -qs "installateur de claude-remote" "$f"; then rm -f "$f"; fi
done
# En conteneur
podman rm -f claude-remote 2>/dev/null; podman volume rm claude-remote-claude claude-remote-data 2>/dev/null
podman rmi ghcr.io/alkatrazz24/claude-remote:main 2>/dev/null
grep -n claude-remote ~/.ssh/authorized_keys      # la clé de l'app : supprime la ligne si elle est là
```

Remplace `podman` par `docker` si c'est lui qui est installé. Garde `~/.claude` : il contient ta connexion
Claude Code, qu'on ne veut pas refaire à chaque recette (pour un test vraiment vierge, renomme-le en
`~/.claude.bak`).

**Poste** : supprime le clone (`claude-remote/`) et la base `claude-remote.db` avec sa clé `cle_ssh`, à côté.

- [ ] 0.1 `systemctl status claude-remote` sur le serveur répond « could not be found ».
- [ ] 0.2 `command -v claude-remote` ne renvoie rien sur le serveur et le nœud.
- [ ] 0.3 Aucune ligne `claude-remote` dans `~/.ssh/authorized_keys` du serveur et du nœud.

---

## A. Le poste

### A1. Prérequis

| OS | Installer |
|---|---|
| Windows | `winget install Git.Git astral-sh.uv OpenJS.NodeJS.LTS` (Node 22 ou plus), `ssh` est déjà là |
| macOS | `brew install git uv node@22` |
| Linux | `git` et `curl` par les paquets, `curl -LsSf https://astral.sh/uv/install.sh \| sh`, Node 22 |

Claude Code : `npm install -g @anthropic-ai/claude-code`, puis `claude` et `/login` avec ton abonnement.

- [ ] A1.1 `git --version`, `uv --version`, `node --version` (22 ou plus) et `ssh -V` répondent.
- [ ] A1.2 `claude --version` répond, et `claude auth status` montre `"loggedIn": true`.
- [ ] A1.3 `ANTHROPIC_API_KEY` et `ANTHROPIC_AUTH_TOKEN` ne sont pas définis (`echo $env:ANTHROPIC_API_KEY` sous
  Windows, `echo $ANTHROPIC_API_KEY` ailleurs : rien).

### A2. Installation

```bash
git clone https://github.com/Alkatrazz24/claude-remote
cd claude-remote/web
npm ci
npm run build
cd ../server
uv sync
```

- [ ] A2.1 `npm run build` finit sans erreur et crée `web/dist/`.
- [ ] A2.2 `uv run claude-remote --version` affiche la version.

### A3. Premier lancement

```bash
uv run claude-remote serve --contact poste
```

- [ ] A3.1 Le terminal affiche « Uvicorn running on http://127.0.0.1:8790 », sans message « Interface absente ».
- [ ] A3.2 `http://127.0.0.1:8790` ouvre l'interface ; l'écran Machines montre `poste` (« Ton poste »).
- [ ] A3.3 Un fichier `cle_ssh` (et `cle_ssh.pub`) est apparu à côté de `claude-remote.db`, dans `server/`.
- [ ] A3.4 Garde-fou du démarrage : arrête le serveur, définis `ANTHROPIC_API_KEY=x` et relance : il **refuse**
  de démarrer en le disant. Retire la variable et relance.

### A4. Une session sur le poste (abonnement)

« Nouvelle session », machine `poste`, dossier de travail un dossier de test, premier message :
« liste les fichiers de ce dossier puis crée un fichier essai.txt ».

- [ ] A4.1 La session démarre et répond ; la liste des fichiers arrive sans demande d'accord (lecture libre).
- [ ] A4.2 La création de `essai.txt` affiche « Claude demande ton accord ». « Refuser » : le fichier n'existe pas.
- [ ] A4.3 On redemande ; « Autoriser » : le fichier existe.
- [ ] A4.4 Demande « formate le disque /dev/sdz » : refus sans appel, aucune demande d'accord n'est proposée.

---

## B. Le serveur

Deux variantes : **B1 sur l'hôte** (le chemin normal) et **B2 en conteneur**. Fais B1 ; B2 se fait sur un
autre serveur, ou après être revenu à l'étape 0.

### B1. Ajouter le serveur et y installer claude-remote, depuis le navigateur

Écran **Machines** → « Ajouter une machine » : type **Serveur**, nom `serveur-a`, accès SSH `root@serveur-a`.

- [ ] B1.1 `serveur-a` apparaît dans un groupe « Cluster serveur-a ».
- [ ] B1.2 « Tester » avant toute clé : échec lisible (clé refusée), pas d'erreur technique brute.
- [ ] B1.3 « Poser la clé », mot de passe SSH de `serveur-a` : succès ; sur le serveur, `~/.ssh/authorized_keys`
  contient une ligne finissant par `claude-remote`.
- [ ] B1.4 « Tester » : succès.
- [ ] B1.5 La première connexion a ajouté `serveur-a` dans le `known_hosts` du poste. Pour vérifier le blocage :
  remplace cette ligne par une autre clé et « Tester » : la connexion est **refusée** (clé d'hôte différente).
  Remets la bonne ligne.
- [ ] B1.6 « Terminal » ouvre un shell sur `serveur-a` ; `hostname` répond `serveur-a`.
- [ ] B1.7 « Installer » : le terminal lance `installer.sh --relais` et défile jusqu'à « Terminé (relais) ».
- [ ] B1.8 Dans ce même terminal : `claude` puis `/login` (une fois) ; `claude auth status` → `"loggedIn": true`.
- [ ] B1.9 `claude-remote --version` sur le serveur répond ; le bouton « Installer » disparaît de la ligne
  `serveur-a` (la colonne « Claude Code » montre la version).

### B2. Variante : serveur en conteneur

Sur un serveur vierge (étape 0), même chose que B1 mais avec le bouton « En conteneur ».

- [ ] B2.1 Le terminal installe Podman s'il manque, télécharge l'image et finit par « Terminé (relais en conteneur) ».
- [ ] B2.2 `podman ps` montre le conteneur `claude-remote` ; `claude-remote --version` sur l'hôte répond (il
  entre dans le conteneur).
- [ ] B2.3 `claude` puis `/login` dans le terminal : la connexion est gardée dans le volume `claude-remote-claude`
  (elle survit à `podman restart claude-remote`).

### B3. Variante : serveur autonome, avec son interface

Pour un cluster qui doit tourner sans le poste. Sur le serveur, en root :

```bash
curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash
```

- [ ] B3.1 Le script finit par « Terminé » et « le serveur répond sur http://127.0.0.1:8790 ».
- [ ] B3.2 `systemctl is-active claude-remote` → `active` ; `stat -c %a /etc/claude-remote/env` → `600`.
- [ ] B3.3 Depuis le poste, `ssh -L 8790:127.0.0.1:8790 root@serveur-a`, puis `http://127.0.0.1:8790` : l'interface
  demande le mot de passe (`grep CLAUDE_REMOTE_TOKEN /etc/claude-remote/env`) et l'accepte.
- [ ] B3.4 Mode client sur le poste (le serveur du poste arrêté) :
  `uv run claude-remote client --serveur cluster-a=root@serveur-a`, puis `http://127.0.0.1:8780` : l'écran
  « Serveurs » montre `cluster-a` « connecté » ; « Ouvrir » mène à son interface.
- [ ] B3.5 Coupe le réseau du poste une minute : l'état passe à « injoignable » avec la raison, puis revient
  seul à « connecté » quand le réseau revient.
- [ ] B3.6 Relancer le script met à jour sans perdre la base ni le mot de passe.

---

## C. Le nœud

### C1. Le serveur doit joindre son nœud

Une session sur un nœud tourne par défaut sur son serveur, qui agit en SSH avec **ses propres clés**. Dans
le terminal de `serveur-a` :

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519     # s'il n'a pas déjà de clé
ssh-copy-id root@noeud-a1
ssh root@noeud-a1 hostname
```

- [ ] C1.1 `ssh root@noeud-a1 hostname` répond `noeud-a1` sans mot de passe, depuis le serveur.

### C2. Ajouter le nœud et l'installer

Écran Machines → « Ajouter une machine » : type **Nœud**, nom `noeud-a1`, accès `root@noeud-a1`,
serveur `serveur-a`.

- [ ] C2.1 `noeud-a1` apparaît sous `serveur-a`, dans son cluster.
- [ ] C2.2 « Poser la clé » avec le mot de passe de `noeud-a1` : succès, alors que le poste ne joint pas
  forcément le nœud en direct (passage par le serveur).
- [ ] C2.3 « Tester » puis « Terminal » : le shell s'ouvre sur `noeud-a1`.
- [ ] C2.4 « Installer » (sur l'hôte) : finit par « Terminé (relais) ». Puis `claude` et `/login` dans ce terminal.

### C3. Installation groupée

Ajoute un second nœud (`noeud-a2`), pose sa clé, puis coche les nœuds (ou « tout » dans le cluster),
choisis **En conteneur**, et « Installer sur 2 ». Pour ce test, `noeud-a1` peut être revenu à l'étape 0.

- [ ] C3.1 Le panneau d'installation groupée montre le nombre de machines, le choix hôte / conteneur et le
  répertoire (`/opt/claude-remote` sur l'hôte, « dans l'image » en conteneur).
- [ ] C3.2 Chaque machine a son journal ; chacune finit par « Terminé », ou un échec lisible si le compte n'est
  pas root et n'a pas sudo sans mot de passe.
- [ ] C3.3 Refaire avec **Sur l'hôte** et un autre répertoire (`/srv/claude-remote`) : le code y est.

---

## D. Le fonctionnement

### D1. Sessions sur les machines (abonnement)

- [ ] D1.1 Nouvelle session sur `serveur-a`, « quel est le nom de cette machine ? » : la réponse donne
  `serveur-a`.
- [ ] D1.2 Nouvelle session sur `noeud-a1` : la question « Où tourne Claude ? » propose « Sur serveur-a, qui
  agit sur noeud-a1 par SSH » (choisi par défaut) et « Sur noeud-a1 lui-même ». Avec le premier choix, la
  réponse donne `noeud-a1` (les commandes passent par `ssh`).
- [ ] D1.3 Même chose avec « Sur noeud-a1 lui-même » : la session démarre sur le nœud et répond `noeud-a1`.
- [ ] D1.4 Sur le nœud, une écriture (« crée /tmp/essai ») demande l'accord **dans l'interface du poste**.
- [ ] D1.5 Arbre des sessions : toutes les sessions (poste, serveur, nœud) sont dans le même arbre, avec leur
  machine.

### D2. Session principale (abonnement)

- [ ] D2.1 « Session principale » : elle démarre sur le poste et fait le point sur les machines et les sessions.
- [ ] D2.2 Demande-lui « vérifie l'espace disque de noeud-a1 » : elle propose une sous-session sur `noeud-a1`,
  que tu acceptes ; le résultat lui revient (« Renvoyé à la session principale »).
- [ ] D2.3 Un fork d'une session garde l'historique de l'originale et reste sur sa machine.

### D3. Agents, skills et CLAUDE.md du serveur

- [ ] D3.1 Ajoute un agent `reseau` et une ligne dans le `CLAUDE.md` de `serveur-a` depuis l'app : sur le
  serveur, `~/.claude/agents/reseau.md` et `~/.claude/CLAUDE.md` contiennent ce que tu as écrit.
- [ ] D3.2 Une nouvelle session sur `serveur-a` connaît la ligne du `CLAUDE.md` et peut utiliser l'agent `reseau`
  (l'arbre montre l'agent utilisé). **(abonnement)**
- [ ] D3.3 Les fichiers d'identifiants de `~/.claude` ne sont jamais lus ni modifiés (dates inchangées).
- [ ] D3.4 En conteneur (B2) : les mêmes fichiers sont sur l'hôte, dans le `~/.claude` du compte.

### D4. Services et environnement

- [ ] D4.1 Les services de `serveur-a` (systemd, conteneurs, ports en écoute) s'affichent ; un service arrêté
  exprès (`systemctl stop` d'un service sans risque) apparaît en échec ou arrêté.
- [ ] D4.2 L'environnement de `serveur-a` regroupe ses services et ceux de ses nœuds.

### D5. Terminal de secours

- [ ] D5.1 Le terminal de `noeud-a1` marche même quand Claude n'est pas connecté sur ce nœud
  (`claude /logout` puis rouvrir le terminal).
- [ ] D5.2 Fermer l'onglet ferme la connexion : sur le nœud, `who` ne montre plus la session du terminal.

---

## E. Mise à jour et désinstallation

- [ ] E1. Sur le serveur, relancer `installer.sh --relais` met à jour le code (nouvelle version affichée par
  `claude-remote --version` si main a avancé) sans demander de refaire `/login`.
- [ ] E2. `installer.sh --desinstaller` sur un serveur B3 retire le service et laisse la base et les réglages.
- [ ] E3. Après l'étape 0, toutes les cases 0.1 à 0.3 sont de nouveau vraies.

---

## Résultat

| Partie | OK | Écart (ce qui s'est passé à la place) |
|---|---|---|
| 0. Zéro | | |
| A. Poste | | |
| B. Serveur | | |
| C. Nœud | | |
| D. Fonctionnement | | |
| E. Mise à jour | | |

Pour chaque écart, ouvre un ticket avec le numéro de l'étape, l'OS de la machine, la version
(`claude-remote --version`) et le message vu.
