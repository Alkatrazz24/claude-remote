---
name: gpu-nvidia
description: Vérifier et dépanner des GPU NVIDIA (nvidia-smi, pilote, CUDA, processus, température, accès depuis les conteneurs). À utiliser sur une machine de calcul, quand un GPU n'est pas vu, est saturé ou qu'un job CUDA échoue.
version: 1.0.0
---

# GPU NVIDIA

## Lire

```bash
nvidia-smi                                      # pilote, CUDA, mémoire, utilisation, processus
nvidia-smi --query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw --format=csv
nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv
lspci | grep -i nvidia; lsmod | grep -E '^nvidia'
cat /proc/driver/nvidia/version 2>/dev/null
journalctl -k -b | grep -Ei 'nvrm|xid' | tail   # erreurs Xid : matériel ou pilote
nvidia-ctk --version 2>/dev/null; ls /etc/cdi 2>/dev/null   # GPU dans les conteneurs (CDI)
```

`nvidia-smi` qui échoue avec « couldn't communicate with the driver » : module non chargé (noyau mis à jour
sans le pilote correspondant, ou Secure Boot). Une erreur Xid 79 ou 48 pointe le matériel.

## Agir (demande l'accord)

- Ne pas tuer un processus GPU d'un autre utilisateur sans l'accord de la personne : c'est souvent un calcul long.
- Une réinstallation du pilote ou un changement de noyau demande un redémarrage : le prévoir avec la personne.
