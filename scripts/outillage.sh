#!/usr/bin/env bash
# Met à jour, installe et vérifie l'outillage Claude Code du dépôt (skills, plugins, graphify, LSP),
# sur cette machine puis, par SSH, sur les machines cibles.
#
#   scripts/outillage.sh                       # cette machine : git pull, installation, vérification
#   scripts/outillage.sh --verifier            # vérification seule, rien n'est installé
#   scripts/outillage.sh --tests               # lance aussi les tests du projet (faux Claude)
#   scripts/outillage.sh --ssh root@hote:/chemin/claude-remote   # puis cette cible (répétable)
#
# Les cibles peuvent aussi être listées dans .outillage-cibles (une par ligne, ignoré par git).
# Rien ne consomme l'abonnement Claude : aucune commande `claude -p` n'est lancée.
set -uo pipefail

DEPOT_URL="https://github.com/Alkatrazz24/claude-remote.git"
RACINE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RACINE"
RACINE_NATIVE="$(pwd -W 2>/dev/null || pwd)"  # chemin Windows sous Git Bash (C:/...)

maj=1 installer=1 tests=0 distant=0
cibles=()
while [ $# -gt 0 ]; do
  case "$1" in
    --verifier) installer=0 ;;
    --sans-maj) maj=0 ;;
    --tests) tests=1 ;;
    --distant) distant=1 ;;  # usage interne : lancé par SSH, pas de cibles en cascade
    --ssh) shift; cibles+=("${1:?--ssh attend utilisateur@hote:chemin}") ;;
    -h|--help) sed -n 2,11p "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Option inconnue : $1" >&2; exit 2 ;;
  esac
  shift
done
if [ "$distant" = 0 ] && [ ${#cibles[@]} -eq 0 ] && [ -f .outillage-cibles ]; then
  while read -r ligne; do
    case "$ligne" in ''|'#'*) ;; *) cibles+=("$ligne") ;; esac
  done < .outillage-cibles
fi

echecs=0
ok()     { printf '  \033[32mok\033[0m      %s\n' "$*"; }
ko()     { printf '  \033[31méchec\033[0m   %s\n' "$*"; echecs=$((echecs + 1)); }
etape()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
a()      { command -v "$1" >/dev/null 2>&1; }

json() {  # json <fichier> <expression JS sur d> : affiche le résultat, une valeur par ligne
  node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
           const r=(new Function("d","return "+process.argv[2]))(d);
           console.log([].concat(r).join("\n"))' "$1" "$2"
}

GRAPHIFY_VERSION="$(tr -d '[:space:]' < .claude/skills/graphify/.graphify_version)"

etape "Machine : $(hostname) — dépôt $RACINE"

if [ "$maj" = 1 ]; then
  etape "Mise à jour du dépôt"
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    ko "modifications locales : git pull sauté (commiter ou mettre de côté d'abord)"
  elif git pull --ff-only --quiet; then
    ok "git pull ($(git rev-parse --short HEAD))"
  else
    ko "git pull --ff-only a échoué"
  fi
fi

etape "Prérequis"
for outil in git node npm uv python3 claude; do
  if a "$outil"; then ok "$outil"; else ko "$outil introuvable dans le PATH"; fi
done
a node && a claude || { echo; echo "node et claude sont indispensables : arrêt."; exit 1; }

if [ "$installer" = 1 ]; then
  etape "Installation"
  if [ "$(graphify --version 2>/dev/null | grep -Eo '[0-9]+(\.[0-9]+)+' | head -1)" != "$GRAPHIFY_VERSION" ]; then
    uv tool install --force --quiet "graphifyy==$GRAPHIFY_VERSION" && ok "graphify $GRAPHIFY_VERSION" \
      || ko "uv tool install graphifyy==$GRAPHIFY_VERSION"
  fi
  manquants=()
  for b in pyright typescript-language-server tsc; do a "$b" || manquants+=("$b"); done
  if [ ${#manquants[@]} -gt 0 ]; then
    npm install -g --silent pyright typescript-language-server typescript && ok "serveurs de langage (npm -g)" \
      || ko "npm install -g pyright typescript-language-server typescript (droits ? préfixe npm ?)"
  fi

  # Marchés et plugins en portée « local » : écrits dans .claude/settings.local.json (ignoré par git),
  # pour ne pas réécrire .claude/settings.json.
  connus="$(claude plugin marketplace list --json 2>/dev/null | node -e \
    'try{console.log(JSON.parse(require("fs").readFileSync(0)).map(m=>m.name).join("\n"))}catch{}')"
  grep -qx claude-plugins-official <<<"$connus" \
    || claude plugin marketplace add anthropics/claude-plugins-official --scope local >/dev/null 2>&1 \
    || ko "marché claude-plugins-official"
  while IFS='|' read -r nom repo ref; do
    [ -n "$nom" ] || continue
    grep -qx "$nom" <<<"$connus" && continue
    claude plugin marketplace add "$repo${ref:+#$ref}" --scope local >/dev/null 2>&1 || ko "marché $nom ($repo)"
  done < <(json .claude/settings.json \
    'Object.entries(d.extraKnownMarketplaces||{}).map(([n,m])=>[n,m.source.repo,m.source.ref||""].join("|"))')
  while read -r id; do
    [ -n "$id" ] || continue
    claude plugin install "$id" --scope local >/dev/null 2>&1 || ko "installation du plugin $id"
  done < <(json .claude/settings.json 'Object.keys(d.enabledPlugins||{}).filter(k=>d.enabledPlugins[k])')
  ok "marchés et plugins déclarés dans .claude/settings.json"
fi

etape "Vérification"
v="$(graphify --version 2>/dev/null | grep -Eo '[0-9]+(\.[0-9]+)+' | head -1)"
[ "$v" = "$GRAPHIFY_VERSION" ] && ok "graphify $v" || ko "graphify ${v:-absent} (attendu $GRAPHIFY_VERSION)"
for b in pyright-langserver typescript-language-server; do
  a "$b" && ok "$b" || ko "$b absent (plugin LSP sans effet)"
done

liste="$(mktemp)"; trap 'rm -f "$liste"' EXIT
claude plugin list --json > "$liste" 2>/dev/null || echo '[]' > "$liste"
while read -r id; do
  [ -n "$id" ] || continue
  etat="$(json "$liste" "d.filter(p=>p.id==='$id'&&p.enabled&&(!p.projectPath||
    p.projectPath.replace(/\\\\/g,'/').toLowerCase()==='$RACINE_NATIVE'.toLowerCase())).length")"
  [ "$etat" -gt 0 ] && ok "plugin $id" || ko "plugin $id non installé ou désactivé"
done < <(json .claude/settings.json 'Object.keys(d.enabledPlugins||{}).filter(k=>d.enabledPlugins[k])')

[ -f .claude/skills/find-skills/SKILL.md ] && ok "skill find-skills" || ko "skill find-skills absent"
[ -f .claude/skills/graphify/SKILL.md ] && ok "skill graphify" || ko "skill graphify absent"

if a graphify; then
  graphify update . >/dev/null 2>&1 && [ -s graphify-out/graph.json ] && ok "graphe construit (graphify-out/)" \
    || ko "graphify update ."
  [ -n "$(graphify query "garde-fou PreToolUse" 2>/dev/null)" ] && ok "graphify query répond" || ko "graphify query"
  while read -r cmd; do
    echo '{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"README.md"},"session_id":"outillage"}' \
      | bash -c "$cmd" >/dev/null 2>&1 || { ko "crochet : $cmd"; continue; }
  done < <(json .claude/settings.json 'Object.values(d.hooks||{}).flat().flatMap(m=>m.hooks).map(h=>h.command)')
  ok "crochets graphify"
fi

if a pyright; then
  pyright server/src/claude_remote/guard.py >/dev/null 2>&1; code=$?
  [ "$code" -le 1 ] && ok "pyright analyse guard.py" || ko "pyright sur guard.py (code $code)"
fi

if [ "$tests" = 1 ]; then
  etape "Tests du projet (faux Claude)"
  (cd server && uv sync --locked --quiet && uv run pytest -q >/dev/null) && ok "server : pytest" || ko "server : pytest"
  if [ -f web/package.json ] && a npm; then
    (cd web && npm ci --silent && npm test --silent >/dev/null) && ok "web : vitest" || ko "web : vitest"
  fi
fi

for cible in "${cibles[@]}"; do
  hote="${cible%%:*}"; chemin="${cible#*:}"
  [ "$hote" != "$cible" ] || { ko "cible « $cible » : forme attendue utilisateur@hote:chemin"; continue; }
  opts="--distant"; [ "$installer" = 0 ] && opts+=" --verifier"; [ "$tests" = 1 ] && opts+=" --tests"
  etape "Cible $hote"
  # shellcheck disable=SC2029  # chemin et options sont voulus côté distant
  if ssh "$hote" "set -e; [ -d '$chemin/.git' ] || git clone --quiet '$DEPOT_URL' '$chemin';
                  cd '$chemin' && bash scripts/outillage.sh $opts"; then
    ok "cible $hote"
  else
    ko "cible $hote (voir sa sortie ci-dessus)"
  fi
done

echo
if [ "$echecs" -eq 0 ]; then
  echo "Tout est bon. Reste à essayer à la main dans Claude Code : /ponytail-review, /graphify, find-skills."
else
  echo "$echecs point(s) en échec."
fi
[ "$echecs" -eq 0 ]
