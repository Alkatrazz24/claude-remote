"""Garde-fou : décide, avant chaque outil, s'il passe, s'il attend l'accord de la personne ou s'il est refusé.

Trois réponses :

- « allow » : lecture seule (lire un fichier, `cat`, `ls`, `systemctl status`…), l'outil passe.
- « ask »   : l'outil modifie quelque chose (commande qui n'est pas en lecture seule, écriture de
  fichier…). La session attend que la personne autorise ou refuse dans l'interface.
- « deny »  : action irréversible sur les disques ou le cluster, ou accès aux identifiants Claude.
  Jamais via Claude, même avec un accord : la personne la tape elle-même dans un terminal.

Le classement est volontairement prudent : une commande Bash n'est libre que si chacun de ses
morceaux (séparés par `|`, `;`, `&&`, `||`) commence par une commande connue en lecture seule,
sans redirection vers un fichier ni sous-commande. Tout le reste demande un accord.
"""

from __future__ import annotations

import os
import re
import shlex
from dataclasses import dataclass
from typing import Any, Literal

Decision = Literal["allow", "ask", "deny"]


@dataclass(frozen=True)
class Verdict:
    decision: Decision
    reason: str = ""


ALLOW = Verdict("allow")

# --- refus sans appel ---------------------------------------------------------------
# (motif, raison). Les motifs s'appliquent à la commande en minuscules, y compris à ce qui est
# passé à `ssh hôte '…'`, `kubectl exec` ou `bash -c`.
DENY: list[tuple[str, str]] = [
    (r"\bmkfs(\.\w+)?\b", "formatage d'un système de fichiers"),
    (r"\bwipefs\b", "effacement de signatures disque"),
    (r"\bdd\b[^|;&]*\bof=/dev/", "écriture brute sur un périphérique"),
    (r"\bblkdiscard\b", "effacement d'un périphérique"),
    (r"\bmdadm\b[^|;&]*--zero-superblock", "effacement d'un superbloc RAID"),
    (r"\bmdadm\b[^|;&]*--create", "création d'une grappe RAID"),
    (
        r"\b(sgdisk|sfdisk|parted|fdisk)\b[^|;&]*(--zap|-z\b|-o\b|mklabel|--delete|\bd\b)",
        "modification de la table de partitions",
    ),
    (r"\btalosctl\b[^|;&]*\breset\b", "réinitialisation d'un nœud Talos"),
    (
        r"\bkubectl\b[^|;&]*\bdelete\b[^|;&]*\b(ns|namespaces?|pv|persistentvolumes?|nodes?|crds?"
        r"|customresourcedefinitions?)\b",
        "suppression d'un namespace, volume, nœud ou CRD",
    ),
    (
        r"\brm\s+(-[a-z]*r[a-z]*f?|-[a-z]*f[a-z]*r)[a-z]*\s+(--\s+)?(/|/\*|/srv/?|/home/?|/etc/?|/var/?|/usr/?|/boot/?"
        r"|~/?)(\s|$|['\"])",
        "suppression récursive d'un répertoire racine",
    ),
    (r"\bgit\s+push\b[^|;&]*(--force\b|--force-with-lease\b|\s-f\b|\s\+\S)", "réécriture d'historique Git distant"),
    (r":\(\)\s*\{\s*:\|:&\s*\};:", "bombe fork"),
]

# Les identifiants de Claude Code : l'app ne les lit, ne les copie et ne les transmet jamais.
CREDENTIALS = re.compile(r"\.credentials\.json|\.claude\.json|(^|[\s'\"=:/~])\.claude(/|\s|$|['\"])")
CREDENTIALS_REASON = "accès aux identifiants ou aux données de Claude Code"
# L'atelier de la machine (ses agents, ses skills et son CLAUDE.md) se lit librement et s'écrit avec un accord :
# c'est ce que fait une demande d'atelier. Un chemin qui en ressort par `..` reste refusé.
ATELIER = re.compile(r"\.claude/(?:agents/|skills/|claude\.md(?![\w.-]))(?![^\s'\"]*\.\.)", re.IGNORECASE)

# Le contenu d'une clé privée partirait chez Anthropic avec la conversation : sa lecture demande l'accord.
# Son type, sa taille et son empreinte se lisent sans elle (`ssh-keygen -l -f`), comme ses droits (`stat`, `ls`).
CLE_PRIVEE = re.compile(
    r"(^|[\s'\"=/\\])(id_(rsa|dsa|ecdsa|ed25519)(_sk)?|ssh_host_\w+_key|[\w.-]+\.(pem|key|ppk|p12|pfx))(?![\w.-])"
    r"|\.ssh/[^\s'\"]*[*?\[]"  # un motif dans ~/.ssh (`cat ~/.ssh/*`, `id_*`) peut désigner une clé privée
)
CLE_PRIVEE_REASON = "lecture du contenu d'une clé privée (il serait envoyé à Claude)"
# Commandes qui ne lisent pas le contenu du fichier qu'on leur donne.
SANS_CONTENU = frozenset(
    {"ls", "ll", "stat", "file", "test", "[", "du", "realpath", "readlink", "basename", "dirname", "tree", "find",
     "ssh-keygen", "ssh-add", "echo", "printf"}
)  # fmt: skip

# --- à demander : la raison affichée sur la carte -----------------------------------
ASK: list[tuple[str, str]] = [
    (
        r"\b(reboot|poweroff|halt)\b|\bshutdown\b|\bsystemctl\s+(reboot|poweroff|halt|kexec)\b",
        "redémarrage ou arrêt d'une machine",
    ),
    (
        r"\bsystemctl\b[^|;&]*\b(start|stop|restart|reload|enable|disable|mask|unmask|kill|daemon-reload)\b",
        "changement d'état d'un service systemd",
    ),
    (
        r"\b(dnf|yum|apt|apt-get|zypper|pacman|apk)\s+(-\S+\s+)*(install|update|upgrade|remove|erase|reinstall"
        r"|downgrade|autoremove|distro-sync|purge|add|del|-s|-r|-u)\b",
        "installation ou mise à jour de paquets",
    ),
    (r"\b(pip3?|pipx|npm|uv)\s+(-\S+\s+)*(install|uninstall|upgrade|add|remove)\b", "installation de paquets"),
    (r"\b(rpm|dpkg)\s+(-\S+\s+)*-(i|u|e|f|ivh|uvh|fvh|r|p|-install|-upgrade|-erase|-purge)\b", "paquets système"),
    (r"\bmdadm\b", "modification de la grappe RAID"),
    (
        r"\bkubectl\b[^|;&]*\b(delete|apply|create|replace|patch|edit|scale|drain|cordon|uncordon|taint|label"
        r"|annotate|set|exec|rollout\s+(restart|undo))\b",
        "modification d'objets Kubernetes",
    ),
    (r"\bhelm\b[^|;&]*\b(install|upgrade|uninstall|rollback|delete)\b", "changement d'une release Helm"),
    (r"\btalosctl\b", "action sur un nœud Talos"),
    (r"\bargocd\b[^|;&]*\bapp\s+(sync|delete|set|rollback|terminate-op)\b", "action Argo CD"),
    (r"\bansible-playbook\b", "exécution Ansible (vérifie --check / --diff d'abord)"),
    (r"\b(nft|iptables|ip6tables|firewall-cmd|ufw)\b", "modification du pare-feu"),
    (r"\bip\s+(link|addr|address|route)\s+(set|add|del|delete|flush|change|replace)\b", "modification réseau"),
    (r"\b(virsh|virt-install)\b", "action sur une machine virtuelle"),
    (r"\b(podman|docker|crictl|nerdctl)\b", "action sur un conteneur"),
    (r"\b(useradd|userdel|usermod|groupadd|groupdel|passwd|chpasswd|visudo)\b", "gestion de comptes"),
    (r"\brm\b", "suppression de fichiers"),
    (r"\b(chmod|chown|chgrp)\b", "changement de droits"),
    (r"\bcrontab\b", "modification de crontab"),
    (r"\bgit\s+(push|reset\s+--hard|clean|branch\s+-d|checkout|commit|merge|rebase)\b", "action Git"),
    (r"\bsed\b[^|;&]*\s-i", "modification de fichier en place"),
    (r"\b(curl|wget)\b", "requête réseau"),
    (r"\bssh-(keygen|add|copy-id)\b", "création ou modification de clés SSH"),
    (r"\bssh\b", "commande sur une autre machine"),
]

# --- lecture seule ------------------------------------------------------------------
READ_COMMANDS = frozenset(
    {
        "cat", "ls", "ll", "head", "tail", "less", "more", "wc", "sort", "uniq", "cut", "tr", "column",
        "grep", "egrep", "fgrep", "rg", "zgrep", "zcat", "diff", "cmp", "file", "stat", "du", "df",
        "free", "uptime", "uname", "hostname", "whoami", "id", "groups", "date", "pwd",
        "echo", "printf", "true", "which", "type", "whereis", "realpath", "readlink", "basename", "dirname",
        "ps", "pgrep", "top", "lscpu", "lsblk", "lsmem", "lspci", "lsusb", "lsof", "findmnt", "blkid",
        "dmesg", "journalctl", "ss", "netstat", "nproc", "env", "printenv", "getent",
        "sensors", "nvidia-smi", "tree", "md5sum", "sha256sum", "sha1sum", "jq", "yq", "test", "[",
        "who", "w", "last", "lastlog",
    }
)  # fmt: skip

# Commandes de lecture qui écrivent ou changent la machine avec certaines options (`sort -o fichier`, `date -s`…).
# Une lettre seule vaut aussi au milieu d'un groupe d'options courtes (`sort -uo fichier`).
OPTIONS_INTERDITES: dict[str, tuple[str, ...]] = {
    "sort": ("-o", "--output"),
    "tree": ("-o",),
    "yq": ("-i", "--inplace"),
    "date": ("-s", "--set"),
    "dmesg": ("-c", "-C", "-D", "-E", "-n", "--clear", "--read-clear", "--console"),
    "journalctl": ("--vacuum", "--rotate", "--flush", "--sync", "--relinquish", "--setup-keys", "--update-catalog"),
    "ss": ("-K", "--kill"),
}

# Commandes lues seulement avec certains sous-commandes (premier mot → sous-commandes permises).
READ_SUBCOMMANDS: dict[str, frozenset[str]] = {
    "systemctl": frozenset(
        {"status", "is-active", "is-enabled", "is-failed", "list-units", "list-unit-files", "list-timers",
         "show", "cat", "--failed", "--version"}
    ),
    "kubectl": frozenset({"get", "describe", "logs", "top", "version", "api-resources", "explain", "events"}),
    "git": frozenset({"status", "log", "diff", "show", "branch", "remote", "rev-parse", "describe", "blame"}),
    "dnf": frozenset({"list", "info", "check-update", "repolist", "search", "provides", "history"}),
    "apt": frozenset({"list", "show", "search", "policy"}),
    "ip": frozenset({"addr", "address", "a", "link", "route", "r", "neigh", "-br", "-brief", "-4", "-6"}),
    "mdadm": frozenset({"--detail", "-D", "--examine", "-E", "--query", "-Q"}),
    "smartctl": frozenset({"-a", "-H", "-i", "-x", "-A", "--all", "--health", "--info"}),
    "rpm": frozenset({"-q", "-qa", "-qi", "-ql", "-qf", "-qc", "-qd", "-qR"}),
    "ssh-keygen": frozenset(),  # vérifié à part : -l, -y, -L ou -F seulement (empreinte, clé publique)
    "ssh-add": frozenset({"-l", "-L"}),
    "hostnamectl": frozenset({"status"}),
    "timedatectl": frozenset({"status", "show", "list-timezones", "timesync-status", "show-timesync"}),
    "sshd": frozenset({"-t"}),  # la configuration effective
    "find": frozenset(),  # vérifié à part : ni -delete, ni -exec
    "sed": frozenset(),  # vérifié à part : sans -i ni commande d'écriture
}  # fmt: skip

# Agent (anciennement Task) lance un sous-agent dont chaque outil repasse par ce garde-fou ; Skill ne fait que
# charger les instructions d'une skill, dont les commandes repassent elles aussi par ici.
READ_TOOLS = frozenset(
    {"Read", "Glob", "Grep", "LS", "TodoWrite", "NotebookRead", "WebSearch", "Task", "Agent", "Skill"}
)
WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
SYSTEM_DIRS = ("/etc/", "/boot/", "/usr/", "/var/lib/", "/srv/", "/opt/", "/bin/", "/sbin/", "/lib")

# Redirections sans effet sur un fichier, retirées avant l'analyse.
_HARMLESS_REDIRECT = re.compile(r"\d?>\s*/dev/null|\d?>&\d|&>\s*/dev/null")
_SPLIT = re.compile(r"\|\||&&|[|;&\n]")


def classify(tool_name: str, tool_input: dict[str, Any], permission_mode: str = "default", cwd: str = "/") -> Verdict:
    """Classe un appel d'outil. `permission_mode` est celui de la session (default, acceptEdits ou plan)."""
    text = _flat(tool_input)
    if _credentials(text):
        return Verdict("deny", CREDENTIALS_REASON)
    if tool_name == "Bash":
        return classify_command(str(tool_input.get("command") or ""))
    if tool_name in ("Read", "NotebookRead") and CLE_PRIVEE.search(str(tool_input.get("file_path") or "")):
        return Verdict("ask", CLE_PRIVEE_REASON)
    if tool_name == "Grep" and re.search(r"(^|/)\.ssh(/|$)", str(tool_input.get("path") or "")):
        return Verdict("ask", CLE_PRIVEE_REASON)  # chercher dans ~/.ssh afficherait des lignes de clés privées
    if tool_name in READ_TOOLS:
        return ALLOW
    if tool_name in WRITE_TOOLS:
        if permission_mode == "plan":
            return Verdict("deny", "mode plan : aucune modification de fichier")
        path = str(tool_input.get("file_path") or tool_input.get("notebook_path") or "")
        if any(path.startswith(d) for d in SYSTEM_DIRS):
            return Verdict("ask", f"écriture dans un fichier système ({path})")
        if permission_mode == "acceptEdits" and _inside(path, cwd):
            return ALLOW
        return Verdict("ask", f"écriture du fichier {path or '?'}")
    return Verdict("ask", f"outil {tool_name}")


def classify_command(command: str) -> Verdict:
    cmd = command.strip().lower()
    if not cmd:
        return ALLOW
    for pattern, reason in DENY:
        if re.search(pattern, cmd):
            return Verdict("deny", reason)
    if _credentials(cmd):
        return Verdict("deny", CREDENTIALS_REASON)
    if _lit_cle_privee(cmd):
        return Verdict("ask", CLE_PRIVEE_REASON)
    if _read_only(command.strip()):  # la casse compte pour certaines options (`ssh-keygen -P` / `-p`)
        return ALLOW
    for pattern, reason in ASK:
        if re.search(pattern, cmd):
            return Verdict("ask", reason)
    return Verdict("ask", "commande qui n'est pas en lecture seule")


def _credentials(text: str) -> bool:
    return bool(CREDENTIALS.search(ATELIER.sub("/", text)))


def _lit_cle_privee(cmd: str) -> bool:
    """Un morceau de la commande lit-il une clé privée (`cat ~/.ssh/id_ed25519`, `base64 serveur.key`…) ?"""
    for part in _SPLIT.split(_HARMLESS_REDIRECT.sub(" ", cmd)):
        mots = part.split()
        while mots and mots[0] in ("sudo", "time", "nice"):
            mots = mots[1:]
        if mots and mots[0].rsplit("/", 1)[-1] not in SANS_CONTENU and CLE_PRIVEE.search(" ".join(mots[1:])):
            return True
    return False


def _ssh_keygen_lecture(args: list[str]) -> bool:
    """`ssh-keygen` ne fait que lire avec -l (empreinte), -y (clé publique d'une clé privée), -L (certificat) ou
    -F (recherche dans known_hosts), accompagnés de -f, -P, -E, -v. Tout le reste crée ou modifie une clé."""
    lettres = "".join(a[1:] for a in args if a.startswith("-") and not a.startswith("--"))
    return bool(lettres) and set(lettres) <= set("lyLFfPEv") and bool(set(lettres) & set("lyLF"))


def _read_only(cmd: str) -> bool:
    cleaned = _HARMLESS_REDIRECT.sub(" ", cmd)
    if any(tok in cleaned for tok in (">", "<(", "$(", "`", "\\\n")):
        return False
    return all(_read_only_part(part) for part in _SPLIT.split(cleaned) if part.strip())


def _read_only_part(part: str) -> bool:
    try:
        brut = shlex.split(part)
    except ValueError:
        return False
    words = [w.lower() for w in brut]
    while words and re.fullmatch(r"[a-z_][a-z0-9_]*=\S*", words[0]):  # VAR=valeur devant la commande
        words = words[1:]
    if words and words[0] in ("sudo", "time", "nice", "timeout"):
        words = words[1:]
        while words and (words[0].startswith("-") or words[0].isdigit()):
            words = words[1:]
    if not words:
        return True
    name, args = words[0].rsplit("/", 1)[-1], words[1:]
    if name in READ_COMMANDS:
        if name in ("env", "printenv") and args:  # `env cmd` lancerait cmd
            return False
        if name == "uniq" and len([a for a in args if not a.startswith("-")]) > 1:  # `uniq entrée sortie`
            return False
        return not any(_option(brut_arg, o) for brut_arg in brut[len(brut) - len(args) :]
                       for o in OPTIONS_INTERDITES.get(name, ()))  # fmt: skip
    if name == "find":
        return not any(a in ("-delete", "-exec", "-execdir", "-ok", "-okdir") or a.startswith(("-fprint", "-fls"))
                       for a in args)  # fmt: skip
    if name == "ssh-keygen":
        return _ssh_keygen_lecture(brut[len(brut) - len(args) :])
    if name == "sed":
        # Ni -i, ni les commandes `w`/`W` (écrire un fichier) et `e` (lancer une commande), seules ou en drapeau
        # de `s///` : prudent, un mot qui y ressemble (`/name/`) demande aussi l'accord.
        return not any(a.startswith("-i") or a == "--in-place" for a in args) and not re.search(
            r"(^|[;}\s\d$/!gpimM])[ewW](?![a-z0-9])", part[part.lower().find("sed") + 3 :]
        )
    allowed = READ_SUBCOMMANDS.get(name)
    if not allowed:
        return False
    sub = _subcommand(args, allowed)
    if name in ("mdadm", "smartctl", "rpm"):
        return any(a in allowed for a in args) and not any(a.startswith("--") and a not in allowed for a in args)
    if name == "git" and any(a == "-c" or a.startswith(("--output", "--ext-diff", "--config-env")) for a in args):
        return False  # `git -c core.fsmonitor=… status` lancerait une commande, `--output` écrit un fichier
    if name == "git" and sub == "remote" and any(a in _GIT_REMOTE_ECRIT for a in args):
        return False
    if name == "git" and sub == "branch":
        return not any(a in ("-d", "-D", "-m", "-M", "--delete", "--move") for a in args)
    if name == "ip":
        return not any(a in ("add", "del", "delete", "set", "flush", "change", "replace") for a in args)
    if name in ("systemctl", "hostnamectl", "timedatectl") and not args:
        return True
    return sub in allowed


_GIT_REMOTE_ECRIT = frozenset(
    {"add", "remove", "rm", "rename", "set-url", "set-head", "set-branches", "prune", "update"}
)


def _option(arg: str, option: str) -> bool:
    """`arg` est-il l'option `option` (`--set=…` pour `--set`, `-uo` pour `-o`) ?"""
    if option.startswith("--"):
        return arg.startswith(option)
    return arg.startswith("-") and not arg.startswith("--") and option[1] in arg[1:]


# Options suivies d'une valeur, à sauter pour trouver la sous-commande (`kubectl -n ai get pods`).
_VALUE_OPTIONS = frozenset({"-n", "--namespace", "--context", "--kubeconfig", "-c", "-C", "--git-dir", "--work-tree"})


def _subcommand(args: list[str], allowed: frozenset[str]) -> str | None:
    skip = False
    for a in args:
        if skip:
            skip = False
        elif a in allowed:
            return a
        elif a in _VALUE_OPTIONS:
            skip = True
        elif not a.startswith("-"):
            return a
    return None


def _inside(path: str, cwd: str) -> bool:
    if not path.startswith("/"):
        return ".." not in path.split("/")
    base = os.path.expanduser(cwd).rstrip("/") + "/"  # « ~ » : le dossier personnel de cette machine
    return path.startswith(base) and "/../" not in path


def _flat(value: Any) -> str:
    if isinstance(value, dict):
        return " ".join(_flat(v) for v in value.values())
    if isinstance(value, list):
        return " ".join(_flat(v) for v in value)
    return str(value)
