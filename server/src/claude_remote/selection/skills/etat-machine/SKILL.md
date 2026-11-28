---
name: etat-machine
description: Faire l'état de santé d'une machine Linux en lecture seule (charge, mémoire, disques, services en échec, erreurs récentes du journal). À utiliser quand on demande « comment va cette machine », avant toute intervention, ou pour un premier diagnostic.
version: 1.0.0
---

# État d'une machine

Un tour d'horizon **en lecture seule**, à faire avant de proposer quoi que ce soit. Rien ici ne modifie la machine.

## Commandes, dans cet ordre

```bash
hostnamectl 2>/dev/null || uname -a          # système, noyau
uptime                                      # charge sur 1, 5, 15 min (à comparer à nproc)
nproc; free -h                              # cœurs, mémoire et swap
df -hT -x tmpfs -x devtmpfs -x overlay      # disques ; alerter au-delà de 85 %
df -i -x tmpfs -x devtmpfs | awk 'NR==1 || $5+0 > 80'   # inodes presque pleins
systemctl --failed --no-legend              # services en échec
journalctl -p err -b --since "-2h" --no-pager | tail -n 40   # erreurs récentes
ps -eo pid,user,%cpu,%mem,etime,comm --sort=-%cpu | head -n 8
cat /proc/mdstat 2>/dev/null                # RAID logiciel, s'il y en a
```

## Rendre compte

Un tableau court : **OK / à surveiller / problème** pour charge, mémoire, disques, services, journal, RAID.
Pour chaque problème : le fait observé (la ligne de commande et la valeur), la cause probable, et la
prochaine vérification. Ne propose une action qui modifie la machine qu'après ce bilan, et dis ce qu'elle
change ; elle passera par l'accord de la personne.
