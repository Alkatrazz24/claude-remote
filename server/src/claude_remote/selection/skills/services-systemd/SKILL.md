---
name: services-systemd
description: Diagnostiquer, relancer et configurer des services systemd (status, journalctl, unités, timers, overrides). À utiliser quand un service ne démarre pas, redémarre en boucle, ou qu'il faut en créer ou modifier un.
version: 1.0.0
---

# Services systemd

## Diagnostiquer (lecture seule)

```bash
systemctl status <svc> --no-pager -l
journalctl -u <svc> -b --no-pager -n 100        # depuis le démarrage
journalctl -u <svc> --since "-30min" -o cat     # messages seuls
systemctl cat <svc>                             # unité effective, avec ses overrides
systemctl show <svc> -p ExecStart,User,WorkingDirectory,Restart,NRestarts,Result
systemctl list-dependencies <svc> --reverse
systemctl list-timers --all                     # tâches planifiées
```

Lire `Result=` et le code de sortie : `exit-code` (le programme a échoué : voir son journal),
`timeout` (démarrage trop long), `start-limit-hit` (trop de redémarrages : corriger la cause, puis
`systemctl reset-failed <svc>`). Un service en conteneur (Quadlet, `*.container`) se lit pareil ; son unité
générée se voit avec `systemctl cat`.

## Modifier (demande l'accord)

- Ne jamais éditer `/usr/lib/systemd/system/*` : passer par un override,
  `/etc/systemd/system/<svc>.service.d/override.conf`, puis `systemctl daemon-reload`.
- `systemctl restart <svc>` puis revérifier `status` et le journal. Un service critique (sshd, réseau,
  pare-feu) se relance après avoir vérifié sa configuration (`sshd -t`, `nft -c -f …`), jamais à l'aveugle :
  une erreur coupe l'accès à la machine.
- Après la modification, montrer l'état avant et après.
