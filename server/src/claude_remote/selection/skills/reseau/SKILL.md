---
name: reseau
description: Diagnostiquer le réseau d'une machine Linux (interfaces, routes, ports en écoute, DNS, pare-feu nftables/firewalld/ufw, Tailscale). À utiliser quand une machine ou un service est injoignable, ou avant de toucher au pare-feu.
version: 1.0.0
---

# Réseau

## Lire, du plus proche au plus loin

```bash
ip -br addr; ip route; ip -6 route | head
ss -tulpn                                   # ports en écoute et processus
resolvectl status 2>/dev/null || cat /etc/resolv.conf
getent hosts <nom>                          # résolution telle que la voient les programmes
ping -c 3 -W 2 <hôte>; tracepath -n <hôte>
curl -sS -m 5 -o /dev/null -w '%{http_code} %{time_total}s\n' http://<hôte>:<port>/
nft list ruleset 2>/dev/null | head -n 80 || iptables -S
firewall-cmd --list-all 2>/dev/null; ufw status verbose 2>/dev/null
tailscale status 2>/dev/null
```

Raisonner par couche : interface active → adresse → route → DNS → port en écoute → pare-feu → service.

## Modifier (demande l'accord)

Une erreur de pare-feu ou de route coupe l'accès SSH, y compris celui de claude-remote :
- vérifier la syntaxe avant d'appliquer (`nft -c -f fichier`) ;
- préférer une règle temporaire (`firewall-cmd` sans `--permanent`) puis la rendre permanente une fois testée ;
- ne jamais retirer la règle qui laisse passer SSH, ni arrêter l'interface par laquelle on est connecté.
