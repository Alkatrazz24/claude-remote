#!/usr/bin/env bash
# Installe (ou met à jour) le serveur claude-remote sur une machine Linux avec systemd, en une commande.
#
#   curl -fsSL https://raw.githubusercontent.com/Alkatrazz24/claude-remote/main/scripts/installer.sh | sudo bash
#   sudo scripts/installer.sh                    # depuis un clone : même chose
#   sudo scripts/installer.sh --ref <commit>     # une version précise (branche, étiquette ou commit)
#   sudo scripts/installer.sh --port 8790 --host 127.0.0.1
#   sudo scripts/installer.sh --sans-service     # construit seulement, sans systemd
#   sudo scripts/installer.sh --dossier /srv/claude-remote   # un autre dossier que /opt/claude-remote
#   sudo scripts/installer.sh --relais           # machine pilotée par SSH : la commande seule, sans interface
#   sudo scripts/installer.sh --relais --conteneur   # la même, mais dans l'image (Podman ou Docker)
#   sudo scripts/installer.sh --desinstaller     # retire le service (garde la base et le code)
#
# Ce que fait le script, et rien d'autre :
#   1. installe uv (qui fournit Python 3.12) et Node.js 22 s'ils manquent ;
#   2. clone le dépôt dans /opt/claude-remote (ou le met à jour), construit l'interface et le serveur ;
#   3. pose /etc/claude-remote/env (0600) et le service claude-remote, puis vérifie /api/health.
# Relancer le script met à jour l'installation. Il ne touche jamais aux identifiants Claude : connecte
# Claude Code toi-même, une fois, avec ton abonnement (`claude` puis `/login`).
set -euo pipefail

DEPOT_URL="https://github.com/Alkatrazz24/claude-remote.git"
NODE_MAJEUR=22

ref="main" host="127.0.0.1" port="8790" service=1 desinstaller=0 relais=0 conteneur=0
IMAGE="ghcr.io/alkatrazz24/claude-remote:main"
dossier="/opt/claude-remote" donnees="/var/lib/claude-remote" config="/etc/claude-remote"
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) shift; ref="${1:?--ref attend une branche, une étiquette ou un commit}" ;;
    --host) shift; host="${1:?--host attend une adresse}" ;;
    --port) shift; port="${1:?--port attend un numéro}" ;;
    --dossier) shift; dossier="${1:?--dossier attend un chemin}" ;;
    --sans-service) service=0 ;;
    --relais) relais=1 service=0 ;;
    --conteneur) conteneur=1 ;;
    --desinstaller) desinstaller=1 ;;
    -h|--help)  # lancé par `curl … | bash`, $0 n'est pas le script : on renvoie à son en-tête
      if [ -f "$0" ]; then sed -n 2,19p "$0" | sed 's/^# \{0,1\}//'; else echo "Options : voir l'en-tête de $DEPOT_URL (scripts/installer.sh)"; fi
      exit 0 ;;
    *) echo "Option inconnue : $1 (voir --help)" >&2; exit 2 ;;
  esac
  shift
done

etape() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
info()  { printf '  %s\n' "$*"; }
avert() { printf '  \033[33mattention\033[0m %s\n' "$*"; }
stop()  { printf '\n\033[31mÉchec :\033[0m %s\n' "$*" >&2; exit 1; }
a() { command -v "$1" >/dev/null 2>&1; }

# Relance une commande réseau jusqu'à 3 fois (DNS ou registre parfois capricieux).
reessayer() {
  local n
  for n in 1 2 3; do
    "$@" && return 0
    [ "$n" -lt 3 ] && { avert "échec, nouvel essai dans $((n * 5)) s : $*"; sleep $((n * 5)); }
  done
  return 1
}

[ "$(id -u)" -eq 0 ] || stop "lance le script en root (sudo)."
[ "$(uname -s)" = Linux ] || stop "le script vise Linux (systemd)."

if [ "$desinstaller" = 1 ]; then
  etape "Désinstallation du service"
  systemctl disable --now claude-remote 2>/dev/null || true
  rm -f /etc/systemd/system/claude-remote.service
  [ -L /usr/local/bin/claude-remote ] && rm -f /usr/local/bin/claude-remote
  systemctl daemon-reload
  info "Service retiré. Restent : $dossier (code), $donnees (base), $config (réglages)."
  exit 0
fi

# Utilise le gestionnaire de paquets de la distribution, quel qu'il soit.
paquets() {
  if a dnf; then dnf install -y "$@"
  elif a apt-get; then DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  elif a zypper; then zypper --non-interactive install "$@"
  elif a pacman; then pacman -S --noconfirm --needed "$@"
  elif a apk; then apk add "$@"
  else return 1
  fi
}

# Le compte qui reçoit les connexions SSH (celui qui a lancé sudo) : c'est lui qui fait tourner le relais.
compte="${SUDO_USER:-root}"
maison_compte="$(getent passwd "$compte" | cut -d: -f6)"

# Relais en conteneur : l'image tourne en continu, et deux petites commandes de l'hôte y entrent.
# `ssh <machine> claude-remote relay` arrive donc dans le conteneur ; Claude n'y voit que le conteneur,
# le réseau de l'hôte et les clés SSH du compte (en lecture seule) pour joindre les autres machines.
if [ "$conteneur" = 1 ]; then
  [ "$relais" = 1 ] || stop "--conteneur va avec --relais."
  etape "Moteur de conteneurs"
  if a podman; then moteur=podman
  elif a docker; then moteur=docker
  else
    info "installation de podman"
    { a apt-get && apt-get update -qq; } || true
    paquets podman >/dev/null 2>&1 || stop "impossible d'installer podman"
    moteur=podman
  fi
  info "$moteur : $($moteur --version)"

  etape "Image"
  reessayer "$moteur" pull --quiet "$IMAGE" >/dev/null \
    || stop "téléchargement de $IMAGE impossible (le paquet ghcr est-il public ?)"
  info "$IMAGE"

  etape "Conteneur"
  "$moteur" rm -f claude-remote >/dev/null 2>&1 || true
  cles=()
  [ -d "$maison_compte/.ssh" ] && cles=(-v "$maison_compte/.ssh:/root/.ssh:ro")
  # L'atelier (agents, skills, CLAUDE.md) reste sur l'hôte, dans le ~/.claude du compte, pour que l'app
  # le modifie par SFTP ; les identifiants Claude, eux, restent dans le volume.
  atelier="$maison_compte/.claude"
  mkdir -p "$atelier/agents" "$atelier/skills" && touch "$atelier/CLAUDE.md"
  chown "$compte:" "$atelier" "$atelier/agents" "$atelier/skills" "$atelier/CLAUDE.md" 2>/dev/null || true
  "$moteur" run -d --name claude-remote --restart unless-stopped --network host \
    -v claude-remote-claude:/root/.claude -v claude-remote-data:/data "${cles[@]}" \
    -v "$atelier/agents:/root/.claude/agents" -v "$atelier/skills:/root/.claude/skills" \
    -v "$atelier/CLAUDE.md:/root/.claude/CLAUDE.md" \
    "$IMAGE" sleep infinity >/dev/null || stop "le conteneur ne démarre pas"
  info "conteneur claude-remote lancé (réseau de l'hôte ; identifiants Claude dans le volume claude-remote-claude)"
  # Le conteneur appartient à root : un autre compte y entre par sudo (sans mot de passe pour le relais).
  for cmd in claude-remote claude; do
    f="/usr/local/bin/$cmd"
    if [ -e "$f" ] && [ ! -L "$f" ] && ! grep -q "installateur de claude-remote" "$f" 2>/dev/null; then
      avert "$f existe déjà (installé à part) : laissé tel quel ; Claude du conteneur : $moteur exec -it claude-remote $cmd"
      continue
    fi
    rm -f "$f"
    {
      echo '#!/bin/sh'
      echo "# Posé par l'installateur de claude-remote (--conteneur) : la commande tourne dans le conteneur."
      echo 's=; [ "$(id -u)" = 0 ] || s="sudo -n"'
      echo "if [ -t 0 ]; then exec \$s $moteur exec -it claude-remote $cmd \"\$@\"; fi"
      echo "exec \$s $moteur exec -i claude-remote $cmd \"\$@\""
    } > "/usr/local/bin/$cmd"
    chmod 0755 "/usr/local/bin/$cmd"
  done
  [ "$compte" != root ] && avert "$compte entre dans le conteneur par « sudo -n $moteur » : il lui faut sudo sans mot de passe pour $moteur."

  etape "Terminé (relais en conteneur)"
  info "$(claude-remote --version) dans le conteneur"
  if "$moteur" exec claude-remote claude auth status 2>/dev/null | grep -q '"loggedIn": *true'; then
    info "Claude Code est connecté : la machine est prête."
  else
    info "Dernière étape, une seule fois : lance « claude » puis « /login » (ton abonnement)."
  fi
  exit 0
fi

node_ok() { a node && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge "$NODE_MAJEUR" ]; }

etape "Prérequis"
a apt-get && apt-get update -qq || true
for outil in git curl tar; do
  a "$outil" || { info "installation de $outil"; paquets "$outil" || stop "impossible d'installer $outil"; }
done
info "git : $(git --version)"

# uv, dans /usr/local/bin pour que le service le trouve aussi.
export PATH="/usr/local/bin:$PATH"
if ! a uv; then
  info "installation de uv"
  inst_uv="$(mktemp)"
  reessayer curl -fsSL -o "$inst_uv" https://astral.sh/uv/install.sh || stop "téléchargement de l'installateur de uv impossible"
  env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh "$inst_uv" >/dev/null || stop "installation de uv impossible"
  rm -f "$inst_uv"
  hash -r
fi
a uv || stop "uv introuvable après installation"
info "uv : $(uv --version)"

# Node.js 22 (pour construire l'interface ; un relais n'en a pas besoin) : d'abord les paquets de la distribution, sinon l'archive officielle (vérifiée par SHA-256).
if [ "$relais" = 0 ] && ! node_ok; then
  info "recherche de Node.js $NODE_MAJEUR dans les paquets de la distribution"
  { paquets "nodejs$NODE_MAJEUR" "nodejs$NODE_MAJEUR-npm" || paquets nodejs npm; } >/dev/null 2>&1 || true
  hash -r
fi
if [ "$relais" = 0 ] && ! node_ok; then
  case "$(uname -m)" in
    x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) stop "architecture non prise en charge : $(uname -m)" ;;
  esac
  a xz || paquets xz-utils >/dev/null 2>&1 || paquets xz >/dev/null 2>&1 || stop "impossible d'installer xz"
  base="https://nodejs.org/dist/latest-v$NODE_MAJEUR.x"
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  reessayer curl -fsSL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt" || stop "liste des versions de Node introuvable"
  archive="$(grep -o "node-v[0-9.]*-linux-$arch.tar.xz" "$tmp/SHASUMS256.txt" | head -1)"
  [ -n "$archive" ] || stop "archive Node.js introuvable pour linux-$arch"
  info "installation de $archive dans /opt/nodejs"
  reessayer curl -fsSL -o "$tmp/$archive" "$base/$archive" || stop "téléchargement de Node.js impossible"
  (cd "$tmp" && grep " $archive\$" SHASUMS256.txt | sha256sum -c --quiet -) || stop "somme SHA-256 de Node.js incorrecte"
  rm -rf /opt/nodejs && mkdir -p /opt/nodejs
  tar -xJf "$tmp/$archive" -C /opt/nodejs --strip-components=1
  for b in node npm npx; do ln -sf "/opt/nodejs/bin/$b" "/usr/local/bin/$b"; done
  hash -r
fi
if [ "$relais" = 0 ]; then
  node_ok || stop "Node.js $NODE_MAJEUR introuvable après installation"
  info "node : $(node --version), npm : $(npm --version)"
fi

# Claude Code : on vérifie seulement. La connexion se fait à la main, avec l'abonnement de la personne.
# Le service tourne en root : ce sont les identifiants Claude de root qui comptent, même lancé par sudo.
maison_root="$(getent passwd root | cut -d: -f6)"
claude_bin="$(command -v claude || true)"
for m in "$maison_compte" "$maison_root"; do
  if [ -z "$claude_bin" ] && [ -x "$m/.local/bin/claude" ]; then claude_bin="$m/.local/bin/claude"; fi
done
if [ "$relais" = 1 ]; then
  :  # un relais vérifie Claude Code à la fin, pour le compte SSH
elif [ -z "$claude_bin" ]; then
  avert "Claude Code n'est pas installé : https://docs.claude.com/fr/docs/claude-code/setup"
  avert "l'interface marchera, mais les sessions échoueront tant que Claude Code manque."
elif HOME="$maison_root" "$claude_bin" auth status 2>/dev/null | grep -q '"loggedIn": *true'; then
  info "claude : connecté ($("$claude_bin" --version))"
else
  avert "Claude Code n'est pas connecté : lance « claude » puis « /login », une seule fois."
fi
for var in ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN; do
  if [ -n "${!var:-}" ]; then avert "$var est défini ici : retire-le, claude-remote fonctionne avec l'abonnement uniquement."; fi
done

etape "Code ($ref)"
if [ -d "$dossier/.git" ]; then
  info "mise à jour de $dossier"
  reessayer git -C "$dossier" fetch --quiet origin "$ref" || stop "git fetch impossible"
  git -C "$dossier" checkout --quiet --force FETCH_HEAD
else
  [ -e "$dossier" ] && stop "$dossier existe mais n'est pas un clone de claude-remote"
  reessayer git clone --quiet "$DEPOT_URL" "$dossier" || stop "git clone impossible"
  git -C "$dossier" checkout --quiet "$ref"
fi
info "version : $(git -C "$dossier" log -1 --format='%h %s')"

etape "Construction"
# Python géré par uv, rangé avec l'app pour que le service le trouve.
export UV_PYTHON_INSTALL_DIR="$dossier/.python" UV_CACHE_DIR="$dossier/.cache/uv"
export npm_config_cache="$dossier/.cache/npm" npm_config_update_notifier=false
if [ "$relais" = 0 ]; then
  (cd "$dossier/web" && reessayer npm ci --no-audit --no-fund --loglevel=error && npm run build --silent) \
    || stop "construction de l'interface impossible"
  info "interface construite"
fi
(cd "$dossier/server" && reessayer uv sync --locked --no-dev --quiet) || stop "installation du serveur impossible"
"$dossier/server/.venv/bin/claude-remote" --help >/dev/null || stop "la commande claude-remote ne se lance pas"
# Dans le PATH, pour qu'un nœud de contact puisse lancer `ssh <cette machine> claude-remote relay`.
ln -sf "$dossier/server/.venv/bin/claude-remote" /usr/local/bin/claude-remote
info "serveur installé (commande claude-remote dans /usr/local/bin)"

if [ "$relais" = 1 ]; then
  # Claude Code : celui qu'embarque le Claude Agent SDK, si la machine n'en a pas déjà un.
  if [ -z "$claude_bin" ]; then
    embarque="$("$dossier/server/.venv/bin/python" -c \
      'import claude_agent_sdk, pathlib; print(pathlib.Path(claude_agent_sdk.__file__).parent / "_bundled" / "claude")')"
    if [ -x "$embarque" ]; then
      ln -sf "$embarque" /usr/local/bin/claude
      claude_bin=/usr/local/bin/claude
      info "claude : $("$claude_bin" --version) (installé avec claude-remote)"
    else
      avert "Claude Code introuvable : https://docs.claude.com/fr/docs/claude-code/setup"
    fi
  fi
  etape "Terminé (relais)"
  if [ -n "$claude_bin" ] && HOME="$maison_compte" "$claude_bin" auth status 2>/dev/null | grep -q '"loggedIn": *true'; then
    info "Claude Code est connecté pour $compte : la machine est prête."
  else
    info "Dernière étape, une seule fois, en tant que $compte : lance « claude » puis « /login » (ton abonnement)."
  fi
  exit 0
fi

if [ "$service" = 0 ]; then
  etape "Terminé (sans service)"
  info "Lancer : $dossier/server/.venv/bin/claude-remote serve --db $donnees/claude-remote.db"
  exit 0
fi

etape "Service"
mkdir -p "$donnees" "$config"
chmod 0700 "$donnees" "$config"
if [ ! -f "$config/env" ]; then
  # Mot de passe de l'interface. Exigé hors de la boucle locale ; utile aussi en local, où d'autres comptes
  # de la machine pourraient sinon piloter Claude en root.
  umask 077
  printf 'CLAUDE_REMOTE_TOKEN=%s\n' "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')" > "$config/env"
  info "jeton créé dans $config/env"
fi
chmod 0600 "$config/env"

chemin="/usr/local/bin:/usr/bin:/bin"
[ -n "$claude_bin" ] && chemin="$(dirname "$claude_bin"):$chemin"
cat > /etc/systemd/system/claude-remote.service <<EOF
[Unit]
Description=claude-remote (sessions Claude Code depuis une interface web)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
Environment=HOME=$maison_root
Environment=PATH=$chemin
Environment=CLAUDE_REMOTE_DB=$donnees/claude-remote.db
EnvironmentFile=$config/env
WorkingDirectory=$donnees
ExecStart=$dossier/server/.venv/bin/claude-remote serve --host $host --port $port
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --quiet claude-remote
systemctl restart claude-remote

etape "Vérification"
adresse="$host"; [ "$adresse" = 0.0.0.0 ] && adresse=127.0.0.1
for _ in $(seq 1 30); do
  curl -fsS "http://$adresse:$port/api/health" >/dev/null 2>&1 && break
  sleep 1
done
if ! curl -fsS "http://$adresse:$port/api/health" >/dev/null 2>&1; then
  journalctl -u claude-remote -n 30 --no-pager >&2 || true
  stop "le serveur ne répond pas sur http://$adresse:$port/api/health"
fi
info "le serveur répond sur http://$adresse:$port"

etape "Terminé"
if [ "$host" = 127.0.0.1 ] || [ "$host" = localhost ]; then
  info "L'interface n'écoute que sur cette machine. Depuis ton poste, ouvre un tunnel :"
  info "  ssh -L $port:127.0.0.1:$port $(id -un)@$(hostname)"
  info "puis http://127.0.0.1:$port dans le navigateur."
else
  info "Interface : http://<adresse-de-cette-machine>:$port"
fi
info "Mot de passe de l'interface : sudo grep CLAUDE_REMOTE_TOKEN $config/env"
info "Journaux : journalctl -u claude-remote -f"
