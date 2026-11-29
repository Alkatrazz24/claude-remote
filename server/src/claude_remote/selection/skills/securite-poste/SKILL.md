---
name: securite-poste
description: Faire le bilan de sécurité d'un poste ou d'un serveur en lecture seule, sous Linux, macOS ou Windows (comptes et droits d'administration, mises à jour de sécurité, pare-feu, antivirus, chiffrement du disque, ports en écoute, programmes lancés au démarrage). À utiliser pour « ma machine est-elle bien sécurisée », ou avant de l'exposer sur un réseau.
version: 1.0.0
---

# Bilan de sécurité d'une machine

Tout ici est **en lecture seule**. Une correction se propose, elle ne se fait pas.

## Linux

```bash
uname -a; cat /etc/os-release | head -3; id
getent passwd | awk -F: '$7 !~ /(nologin|false)$/ {print $1, $3, $7}'   # comptes qui peuvent se connecter
getent group sudo wheel admin 2>/dev/null                                 # droits d'administration
last -n 10 2>/dev/null; who                                               # connexions récentes, sessions ouvertes
ss -tulpn                                     # ports en écoute ; 0.0.0.0 ou [::] = toutes les interfaces
systemctl is-active firewalld ufw nftables 2>/dev/null
dnf check-update --security 2>/dev/null | tail -n 20 || apt list --upgradable 2>/dev/null | head -n 30
lsblk -o NAME,TYPE,FSTYPE,MOUNTPOINT | grep -i crypt   # disque chiffré (LUKS)
systemctl list-unit-files --state=enabled --no-legend | head -n 40   # services lancés au démarrage
find / -xdev -perm -4000 -type f 2>/dev/null | head -n 40           # programmes setuid
```

## macOS

```bash
sw_vers; id
fdesetup status                                  # FileVault
/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate
spctl --status; csrutil status                   # Gatekeeper, protection du système
softwareupdate --list 2>&1 | tail -n 20
lsof -nP -iTCP -sTCP:LISTEN
dscl . -read /Groups/admin GroupMembership
```

## Windows (PowerShell)

Chaque commande PowerShell demande l'accord de la personne dans claude-remote : regroupe-les en peu d'appels.

```powershell
Get-ComputerInfo -Property OsName,OsVersion,OsBuildNumber
Get-LocalUser | Where-Object Enabled | Select-Object Name,LastLogon,PasswordRequired
Get-LocalGroupMember -Group Administrators
Get-NetFirewallProfile | Select-Object Name,Enabled,DefaultInboundAction
Get-MpComputerStatus | Select-Object AntivirusEnabled,RealTimeProtectionEnabled,AntivirusSignatureLastUpdated
Get-BitLockerVolume | Select-Object MountPoint,ProtectionStatus,VolumeStatus   # demande souvent l'administrateur
Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 5
Get-NetTCPConnection -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess
Get-CimInstance Win32_StartupCommand | Select-Object Name,Command,Location
```

`netstat -ano` donne aussi les ports en écoute sans PowerShell.

## Ce qui mérite d'être signalé

- Un port qui écoute sur toutes les interfaces alors qu'il ne sert qu'en local (API, base de données, outil de
  développement) ; en particulier l'API de claude-remote, qui doit rester sur 127.0.0.1 ou un réseau privé.
- Pare-feu coupé, antivirus coupé ou signatures de plus de 7 jours, disque non chiffré sur un portable.
- Plus d'un compte administrateur, un compte sans mot de passe, un compte inconnu.
- Des mises à jour de sécurité en attente depuis plus de deux semaines.
- Un programme lancé au démarrage que la personne ne reconnaît pas.

Pour chaque point : le fait (commande et résultat), le risque, la correction proposée avec sa commande.
