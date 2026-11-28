"""Agents communs et leurs variantes par serveur.

L'agent commun est un agent du catalogue. Une variante ajoute, pour un serveur, ses propres indications (son
réseau, ses machines, ses habitudes) : sur ce serveur, et au besoin sur ses nœuds, le fichier de l'agent est
l'agent commun suivi d'une section balisée qui porte ces indications. Les balises permettent de relire la
section après que le Claude du serveur l'a modifiée, sans toucher à la partie commune.
"""

from __future__ import annotations

import re

DEBUT = "<!-- claude-remote:variante {serveur} -->"
FIN = "<!-- /claude-remote:variante -->"
TITRE = "## Indications propres à {serveur}"


def composer(commun: str, serveur: str, consignes: str) -> str:
    """Le fichier de l'agent sur le serveur : le commun, puis les indications de la variante."""
    return (
        f"{commun.rstrip()}\n\n{DEBUT.format(serveur=serveur)}\n{TITRE.format(serveur=serveur)}\n\n"
        f"{consignes.strip()}\n{FIN}\n"
    )


def extraire(fichier: str) -> str | None:
    """Les indications de la variante dans le fichier de l'agent, ou None s'il n'en a pas."""
    m = re.search(r"<!-- claude-remote:variante [^>]*-->\n(.*?)\n?<!-- /claude-remote:variante -->", fichier, re.S)
    if m is None:
        return None
    return re.sub(r"\A\s*## Indications propres à [^\n]*\n", "", m.group(1)).strip()


def consigne_variante(nom: str, serveur: str, chemin: str, consigne: str) -> str:
    """Le premier message de la session qui fait modifier la variante par le Claude du serveur."""
    return (
        f"[claude-remote · agents] L'agent Claude Code « {nom} » de cette machine est dans `{chemin}`. Il a une "
        f"partie commune à tous les serveurs, puis, entre `{DEBUT.format(serveur=serveur)}` et `{FIN}`, les "
        f"indications propres à {serveur}. Modifie seulement ces indications (garde les deux balises et le titre), "
        "jamais la partie commune ni un autre fichier de ~/.claude. Examine la machine en lecture seule si la "
        "demande l'exige, puis résume ce que tu as changé.\n\n"
        f"Demande : {consigne}"
    )
