---
name: secrets-exposes
description: Chercher en lecture seule les fuites et secrets exposés sur une machine (fichiers .env, jetons et mots de passe en clair, clés dans les dépôts Git ou l'historique du shell, variables d'environnement, fichiers sensibles lisibles par tous), sans jamais recopier un secret. À utiliser pour « y a-t-il une fuite sur ma machine » ou avant de partager un dossier ou un dépôt.
version: 1.0.0
---

# Fuites et secrets exposés

**Lecture seule, et aucun secret recopié.** Un constat donne le chemin, la ligne, le type de secret et 4 caractères
au plus suivis de « … ». Avec `grep`, utilise `-l` (noms de fichiers) ou `-n -o` sur un motif court, jamais la ligne
entière. Ne lis pas `~/.claude` (le garde-fou de claude-remote le refuse) ni le contenu d'une clé privée.

## Où chercher

```bash
# fichiers qui portent souvent des secrets, dans le dossier personnel (pas plus de 4 niveaux)
find ~ -maxdepth 4 \( -name '.env' -o -name '.env.*' -o -name '*.pem' -o -name '*.key' -o -name '*.p12' \
  -o -name '*.pfx' -o -name '*.ppk' -o -name 'credentials' -o -name '.netrc' -o -name '.pgpass' \
  -o -name '.npmrc' -o -name '.pypirc' -o -name '.git-credentials' -o -name '*.kdbx' \) \
  -not -path '*/node_modules/*' -not -path '*/.claude/*' 2>/dev/null

# motifs de jetons connus : seulement les noms de fichiers
grep -rIl --exclude-dir={node_modules,.git,.claude,.venv} -E \
  'AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_|xox[baprs]-|sk-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{35}' \
  ~ 2>/dev/null | head -n 50

# historique du shell : mots de passe ou jetons tapés en clair (compter, ne pas afficher)
grep -cE '(password|passwd|token|secret|api[_-]?key)=' ~/.bash_history ~/.zsh_history 2>/dev/null

# variables d'environnement sensibles : les noms seulement
env | cut -d= -f1 | grep -iE 'token|secret|password|key|credential'

# dépôts Git : secrets suivis par Git, ou adresse distante avec un jeton dedans
find ~ -maxdepth 4 -name .git -type d -not -path '*/node_modules/*' 2>/dev/null | head -n 30
git -C <dépôt> remote -v                     # https://jeton@… : jeton dans l'adresse
git -C <dépôt> log --all --oneline -S 'BEGIN OPENSSH PRIVATE KEY' | head   # clé déjà poussée dans l'historique
```

Sous Windows, les mêmes recherches se font dans `%USERPROFILE%` (avec le bash de Git, `~` y mène), plus
l'historique PowerShell : `%APPDATA%\Microsoft\Windows\PowerShell\PSReadLine\ConsoleHost_history.txt`.

## Permissions des fichiers sensibles

```bash
stat -c '%a %U %n' ~/.ssh ~/.ssh/* 2>/dev/null       # ~/.ssh 700, clés privées 600
find ~ -maxdepth 4 -name '.env*' -perm /o+r 2>/dev/null    # .env lisibles par tous
find ~ -maxdepth 3 -perm -o+w -not -type l 2>/dev/null | head   # fichiers modifiables par tous
stat -c '%a %U %n' /etc/claude-remote/env 2>/dev/null       # mot de passe de claude-remote : 600
```

Sous macOS, `stat -f '%Lp %Su %N'` remplace `stat -c`.

## Rendre compte

Un tableau : fichier ou emplacement, type de secret, gravité (poussé sur Git ou lisible par tous = grave), correction
proposée (révoquer le jeton, le sortir du dépôt et réécrire l'historique, `chmod 600`, déplacer dans un gestionnaire
de secrets). Un jeton qui a fuité se **révoque** : le retirer du fichier ne suffit pas.
