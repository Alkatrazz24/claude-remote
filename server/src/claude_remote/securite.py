"""Diagnostic de sécurité d'une machine par Claude, surtout du poste de la personne.

La personne choisit une machine et les vérifications à faire ; l'app ouvre une session sur cette machine, avec
l'agent « securite » et les skills de sécurité de la sélection claude-remote (si elles y sont installées) et des
consignes qui imposent la lecture seule. Le garde-fou fait le reste : toute commande qui modifie demande l'accord,
la lecture d'une clé privée aussi, et les identifiants de Claude Code restent hors d'atteinte.
"""

from __future__ import annotations

from dataclasses import dataclass

from .models import Machine, MachineRole


@dataclass(frozen=True)
class Verification:
    titre: str
    consigne: str


VERIFICATIONS: dict[str, Verification] = {
    "secrets": Verification(
        "Fuites et secrets exposés",
        "cherche les secrets en clair : fichiers .env, jetons et mots de passe dans les fichiers de configuration, "
        "l'historique du shell et les dépôts Git, variables d'environnement sensibles (skill secrets-exposes)",
    ),
    "permissions": Verification(
        "Permissions des fichiers sensibles",
        "vérifie les droits des fichiers sensibles (~/.ssh, fichiers .env, clés, configurations lisibles par tous, "
        "fichiers modifiables par tous dans le dossier personnel)",
    ),
    "ports": Verification(
        "Ports ouverts et services exposés",
        "liste les ports en écoute, dis lesquels écoutent sur toutes les interfaces plutôt que sur la boucle locale, "
        "et quel programme les tient",
    ),
    "cles-ssh": Verification(
        "Clés SSH",
        "analyse les clés SSH : types et tailles faibles, clés privées sans phrase de passe, authorized_keys "
        "(clés inconnues, options), known_hosts, configuration du client et de sshd (skill cles-ssh)",
    ),
    "comptes": Verification(
        "Comptes et droits d'administration",
        "liste les comptes qui peuvent se connecter, ceux qui ont les droits d'administration (sudo, groupe "
        "Administrateurs), les sessions ouvertes et les dernières connexions",
    ),
    "mises-a-jour": Verification(
        "Mises à jour de sécurité",
        "dis si des mises à jour de sécurité attendent (système, navigateur, Git, Node, Python) et depuis quand",
    ),
    "protection": Verification(
        "Pare-feu, antivirus et chiffrement",
        "vérifie que le pare-feu est actif, l'antivirus (Defender sous Windows) à jour, et le disque chiffré "
        "(BitLocker, FileVault, LUKS)",
    ),
    "claude-remote": Verification(
        "Exposition de claude-remote",
        "vérifie que l'API de claude-remote n'écoute que sur la boucle locale ou un réseau privé, que son mot de "
        "passe n'est lisible que par son compte, et que la clé SSH de l'app est protégée",
    ),
}

SKILLS = ("securite-poste", "secrets-exposes", "cles-ssh")
AGENT = "securite"
TITRE = "Diagnostic sécurité"

REGLES = """\
Règles de ce diagnostic, sans exception :
- Lecture seule. Tu ne modifies rien (ni fichier, ni droit, ni service, ni paquet, ni pare-feu) : tu proposes, \
et la personne décide. Une action proposée dit exactement la commande et ce qu'elle change ; elle passera par son \
accord.
- Tu ne recopies jamais la valeur d'un secret, ni dans tes réponses ni dans un fichier : le chemin, la ligne, le \
type de secret et ses 4 premiers caractères au plus, suivis de « … ».
- Tu ne lis pas le contenu des clés privées : leur empreinte et leur type se lisent avec `ssh-keygen -l -f`, la \
présence d'une phrase de passe avec `ssh-keygen -y -P "" -f` (sortie jetée).
- Tu ne touches pas à ~/.claude ni aux identifiants de Claude Code : le garde-fou de claude-remote le refuse.
- Si une vérification demande des droits que tu n'as pas, dis-le et passe à la suite plutôt que d'insister."""

RENDU = """\
Rends compte en commençant par un tableau : une ligne par vérification, avec OK, À surveiller ou Problème. Puis, \
pour chaque problème, du plus grave au moins grave : le fait observé (commande et résultat, secrets masqués), le \
risque concret, et la correction proposée avec sa commande. Termine par les trois actions à faire en premier."""


def consignes(machine: Machine, choix: list[str]) -> str:
    """Les consignes de la session de diagnostic : le rôle, la machine, les vérifications choisies et les règles."""
    poste = machine.role is MachineRole.CONTACT
    ou = (
        "le poste de la personne, celui d'où elle pilote ses clusters : c'est la machine la plus exposée (navigateur, "
        "dépôts de code, clés SSH vers toutes les autres)"
        if poste
        else f"la machine {machine.name}"
    )
    lignes = [f"{i}. {VERIFICATIONS[c].titre} : {VERIFICATIONS[c].consigne}." for i, c in enumerate(choix, 1)]
    return "\n\n".join(
        [
            f"Tu es le Claude « Sécurité » de claude-remote. Tu fais le diagnostic de sécurité de {ou}. Commence par "
            "reconnaître le système (Linux, macOS ou Windows) et adapte les commandes.",
            f"Utilise l'agent {AGENT} et les skills {', '.join(SKILLS)} s'ils sont installés ; sinon, suis ces "
            "consignes.",
            "Vérifications demandées :\n" + "\n".join(lignes),
            REGLES,
            RENDU,
        ]
    )


def premier_message(machine: Machine, choix: list[str], message: str | None) -> str:
    quoi = ", ".join(VERIFICATIONS[c].titre.lower() for c in choix)
    texte = f"Fais le diagnostic de sécurité de cette machine ({machine.name}) : {quoi}. Ne modifie rien."
    return f"{texte}\n\n{message.strip()}" if message and message.strip() else texte
