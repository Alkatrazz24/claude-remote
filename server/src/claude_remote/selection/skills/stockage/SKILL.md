---
name: stockage
description: Diagnostiquer disques et stockage (espace, inodes, partitions, RAID mdadm, LVM, ZFS, SMART) et trouver ce qui remplit un disque. À utiliser quand un disque est plein, lent, ou qu'un RAID est dégradé.
version: 1.0.0
---

# Stockage

## Lire

```bash
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS,MODEL
df -hT -x tmpfs -x devtmpfs; df -i -x tmpfs -x devtmpfs
du -xh --max-depth=1 <point de montage> 2>/dev/null | sort -h | tail   # ce qui prend la place
cat /proc/mdstat; mdadm --detail /dev/md* 2>/dev/null                  # RAID logiciel
pvs; vgs; lvs 2>/dev/null                                               # LVM
zpool status -x 2>/dev/null; zfs list 2>/dev/null                       # ZFS
smartctl -H -A /dev/<disque> 2>/dev/null                                # santé (paquet smartmontools)
journalctl -k -p warning --since "-1d" | grep -Ei 'ata|nvme|i/o error|blk' | tail
```

Signes d'alerte : `[U_]` dans mdstat (RAID dégradé), `Reallocated_Sector_Ct` ou `Pending_Sector` non nuls,
erreurs d'E/S dans le journal du noyau.

## Libérer de la place (demande l'accord)

Proposer d'abord ce qui est sans risque : `journalctl --vacuum-size=500M`, caches de paquets
(`dnf clean all`, `apt-get clean`), images de conteneurs inutilisées (`podman image prune`). Ne jamais
supprimer de données applicatives, de base de données ou de sauvegarde sans l'accord explicite de la personne,
fichier par fichier.
