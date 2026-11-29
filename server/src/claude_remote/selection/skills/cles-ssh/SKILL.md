---
name: cles-ssh
description: Analyser en lecture seule les clés SSH d'une machine (types et tailles faibles, clés privées sans phrase de passe, permissions, authorized_keys et ses options, known_hosts, configuration du client SSH et de sshd), sans jamais lire le contenu d'une clé privée. À utiliser pour vérifier ses clés SSH ou durcir l'accès SSH d'une machine.
version: 1.0.0
---

# Analyse des clés SSH

**Lecture seule.** Une commande à la fois, sans boucle ni `$(…)` : le garde-fou de claude-remote laisse
passer sans accord les lectures simples. Le contenu d'une clé privée ne se lit jamais (claude-remote demande l'accord si tu essaies) :
`ssh-keygen -l -f` donne type, taille et empreinte, et `ssh-keygen -y -P "" -f` dit si une phrase de passe la protège.

## Clés du compte

```bash
ls -la ~/.ssh
file ~/.ssh/*                                                   # « OpenSSH private key » : les clés privées
ssh-keygen -l -f ~/.ssh/id_ed25519.pub                          # pour chaque .pub : type, taille, empreinte
ssh-keygen -y -P '' -f ~/.ssh/id_ed25519 >/dev/null 2>&1 && echo "SANS phrase de passe" || echo "protégée"
stat -c '%a %n' ~/.ssh ~/.ssh/* 2>/dev/null                    # ~/.ssh 700, clés privées 600, le reste 644 au plus
ssh-add -l 2>/dev/null                                          # clés chargées dans l'agent
```

Sous Windows, les clés sont dans `%USERPROFILE%\.ssh` ; le bash de Git y mène par `~/.ssh`. Les droits se lisent
avec `icacls %USERPROFILE%\.ssh\*` : seuls le compte, SYSTEM et Administrateurs doivent y avoir accès.

## Clés autorisées et hôtes connus

```bash
ssh-keygen -l -f ~/.ssh/authorized_keys 2>/dev/null     # une ligne par clé autorisée à se connecter ici
grep -c . ~/.ssh/authorized_keys 2>/dev/null
grep -nE '^(command|from|no-|restrict|permitopen|environment)' ~/.ssh/authorized_keys 2>/dev/null
grep -c . ~/.ssh/known_hosts 2>/dev/null; grep -c '^|1|' ~/.ssh/known_hosts 2>/dev/null   # entrées, dont hachées
```

Compare les empreintes autorisées à celles de la page **Clés SSH** de claude-remote (clé de l'app, banque de clés) :
une clé qui n'y est pas et que la personne ne reconnaît pas est à signaler en premier.

## Client et serveur SSH

```bash
grep -vE '^\s*(#|$)' ~/.ssh/config 2>/dev/null       # ForwardAgent yes vers tous les hôtes = risque
sshd -T 2>/dev/null | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|permitemptypasswords|x11forwarding|allowagentforwarding|maxauthtries|port) '
grep -vE '^\s*(#|$)' /etc/ssh/sshd_config 2>/dev/null   # si sshd -T demande root
```

## Ce qui mérite d'être signalé

- Clé DSA, ou RSA de moins de 3072 bits : à remplacer par une clé ed25519.
- Clé privée sans phrase de passe sur un poste (un serveur qui joint ses nœuds peut en avoir une, si elle ne sert qu'à
  ça et que le dossier est en 700).
- `~/.ssh` ou une clé privée lisible par d'autres que le compte.
- Clé inconnue dans authorized_keys, ou la même clé autorisée partout sans restriction.
- `PermitRootLogin yes`, `PasswordAuthentication yes` sur une machine exposée, `ForwardAgent yes` pour `Host *`.

Pour chaque point : le fait (commande et empreinte), le risque, et la correction proposée (nouvelle clé ed25519 avec
phrase de passe, `chmod 600`, retrait de la ligne d'authorized_keys depuis la page Clés SSH, réglage de sshd). Les
corrections passent par l'accord de la personne.
