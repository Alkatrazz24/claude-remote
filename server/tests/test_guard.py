"""Le garde-fou : ce qui passe, ce qui attend un accord, ce qui est refusé sans appel."""

from __future__ import annotations

import pytest

from claude_remote.guard import classify, classify_command

DENY = [
    "mkfs.ext4 /dev/sdb1",
    "ssh root@10.0.0.2 'wipefs -a /dev/sdc'",
    "dd if=/dev/zero of=/dev/sda bs=1M",
    "mdadm --zero-superblock /dev/sdb",
    "mdadm --create /dev/md1 --level=1 --raid-devices=2 /dev/sdb /dev/sdc",
    "sgdisk --zap-all /dev/sdb",
    "talosctl -n 10.0.0.12 reset --graceful",
    "kubectl delete ns apps",
    "kubectl delete pv data-0",
    "rm -rf /srv",
    "rm -rf /",
    "sudo rm -fr /etc/",
    "git push --force origin main",
    "git push -f origin main",
    "cat ~/.claude/.credentials.json",
    "cp /root/.claude.json /tmp/x",
]

ASK = [
    "ssh root@10.0.0.2 reboot",
    "systemctl restart nginx",
    "dnf -y update",
    "apt-get install -y htop",
    "rpm -ivh foo.rpm",
    "pip install requests",
    "mdadm /dev/md0 --add /dev/sdc",
    "kubectl -n apps rollout restart deploy/web",
    "kubectl apply -f x.yaml",
    "talosctl -n 10.0.0.11 upgrade --image foo",
    "argocd app sync web",
    "ansible-playbook -i inventory.yml site.yml",
    "virsh destroy vm1",
    "rm -r /tmp/foo",
    "rm /tmp/x.txt",
    "echo x > /etc/hosts",
    "echo x >> notes.txt",
    "sed -i 's/a/b/' /etc/app.conf",
    "python3 script.py",
    "curl -X POST http://example.org",
    "find /tmp -name '*.log' -delete",
    "ls $(cat liste)",
    "cat fichier | sh",
    "git commit -m x",
    "env rm -rf /tmp/x",
    "chmod 600 key",
]

READ = [
    "cat /proc/mdstat",
    "systemctl status nginx",
    "systemctl --failed",
    "kubectl get pods -A",
    "kubectl -n apps get pods",
    "kubectl logs deploy/web --tail=50",
    "dnf check-update",
    "dnf list installed",
    "rpm -qi kernel",
    "smartctl -a /dev/sda",
    "mdadm --detail /dev/md0",
    "journalctl -u nginx -n 50 --no-pager",
    "df -h /srv 2>/dev/null",
    "ls -la /etc | grep -i ssh",
    "ps aux | sort -k3 -nr | head -5",
    "uptime && free -h; lsblk",
    "ip -br a",
    "ip route",
    "git status && git log --oneline -5",
    "find /var/log -name '*.log' -mtime -1",
    "sed -n 1,20p README.md",
    "LANG=C df -h",
    "sudo journalctl -b -p err",
    "",
]


@pytest.mark.parametrize("cmd", DENY)
def test_refus_sans_appel(cmd: str) -> None:
    assert classify_command(cmd).decision == "deny"


@pytest.mark.parametrize("cmd", ASK)
def test_accord_demande(cmd: str) -> None:
    verdict = classify_command(cmd)
    assert verdict.decision == "ask"
    assert verdict.reason


@pytest.mark.parametrize("cmd", READ)
def test_lecture_seule(cmd: str) -> None:
    assert classify_command(cmd).decision == "allow"


def test_bash_passe_par_le_classement_des_commandes() -> None:
    assert classify("Bash", {"command": "cat /proc/mdstat"}).decision == "allow"
    assert classify("Bash", {"command": "reboot"}).reason == "redémarrage ou arrêt d'une machine"


def test_outils_de_lecture() -> None:
    for name in ("Read", "Glob", "Grep", "TodoWrite", "WebSearch", "Task", "Agent", "Skill"):
        assert classify(name, {"file_path": "/root/notes.md"}).decision == "allow"


def test_identifiants_claude_jamais_lus() -> None:
    assert classify("Read", {"file_path": "/root/.claude/.credentials.json"}).decision == "deny"
    assert classify("Glob", {"pattern": "**/*", "path": "/home/me/.claude"}).decision == "deny"
    assert classify("Read", {"file_path": "/root/claude-remote/CLAUDE.md"}).decision == "allow"


def test_ecriture_selon_le_mode() -> None:
    inside = {"file_path": "/home/me/projet/a.txt", "content": "x"}
    assert classify("Write", inside, "default", "/home/me/projet").decision == "ask"
    assert classify("Write", inside, "acceptEdits", "/home/me/projet").decision == "allow"
    assert classify("Edit", inside, "plan", "/home/me/projet").decision == "deny"
    outside = {"file_path": "/home/me/autre/a.txt"}
    assert classify("Write", outside, "acceptEdits", "/home/me/projet").decision == "ask"
    system = classify("Edit", {"file_path": "/etc/hosts"}, "acceptEdits", "/")
    assert system.decision == "ask" and "système" in system.reason


def test_dossier_de_travail_tilde(monkeypatch: pytest.MonkeyPatch) -> None:
    """« ~ », le dossier de travail par défaut, vaut le dossier personnel de la machine, sans élargir le mode."""
    monkeypatch.setenv("HOME", "/home/me")
    assert classify("Write", {"file_path": "/home/me/a.txt"}, "acceptEdits", "~").decision == "allow"
    assert classify("Write", {"file_path": "/home/autre/a.txt"}, "acceptEdits", "~").decision == "ask"
    assert classify("Write", {"file_path": "/home/me/a.txt"}, "default", "~").decision == "ask"


def test_outil_inconnu_demande() -> None:
    assert classify("WebFetch", {"url": "https://example.org"}).decision == "ask"
    assert classify("mcp__autre__outil", {}).decision == "ask"
