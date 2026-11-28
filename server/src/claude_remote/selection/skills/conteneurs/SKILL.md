---
name: conteneurs
description: Inspecter et dépanner des conteneurs Podman ou Docker (ps, logs, inspect, images, volumes, Quadlet, compose). À utiliser quand une application tourne en conteneur, qu'un conteneur redémarre ou qu'il faut le mettre à jour.
version: 1.0.0
---

# Conteneurs (Podman, Docker)

Repérer d'abord l'outil : `command -v podman docker`. Les commandes ci-dessous valent pour les deux
(`podman` ou `docker`). Penser aux conteneurs **rootless** : regarder aussi sous l'utilisateur qui les lance.

## Lire

```bash
podman ps -a --format '{{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Ports}}'
podman logs --tail 100 <nom>
podman inspect <nom> --format '{{.State.Status}} {{.State.ExitCode}} {{.RestartCount}} {{.State.Error}}'
podman stats --no-stream
podman images; podman volume ls; podman system df
ls /etc/containers/systemd ~/.config/containers/systemd 2>/dev/null   # Quadlet
```

Un code de sortie 137 = tué (mémoire ou arrêt forcé : voir `dmesg | grep -i oom`), 125-127 = commande ou
image introuvable.

## Agir (demande l'accord)

- Un conteneur géré par systemd (Quadlet) se relance par `systemctl restart <nom>`, pas par
  `podman restart`, sinon systemd ne le suit plus.
- Mettre à jour : `podman pull <image>` puis relancer le service ; garder l'ancienne image tant que la
  nouvelle n'est pas vérifiée.
- Ne jamais supprimer un volume (`volume rm`, `system prune --volumes`) sans l'accord explicite de la
  personne : ce sont les données.
