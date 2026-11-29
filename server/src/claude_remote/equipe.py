"""L'équipe Claude d'un serveur : une session dédiée par domaine (réseau, logiciels, monitoring, stockage, graphe).

Chaque membre garde, d'une session à l'autre, ses skills, le contexte que la personne lui donne et sa mémoire
(les comptes rendus des sessions closes). Ils entrent dans les consignes de chaque nouvelle session dédiée."""

from __future__ import annotations

from dataclasses import dataclass

from .models import EtatMachine, Machine, MembreEquipe


@dataclass(frozen=True)
class Domaine:
    titre: str
    role: str
    skills: tuple[str, ...]
    premier: str  # premier message, quand la personne n'en donne pas


DOMAINES: dict[str, Domaine] = {
    "reseau": Domaine(
        "Réseau",
        "Tu t'occupes du réseau du cluster : interfaces, adresses, routes, DNS, pare-feu, ports ouverts, liens entre "
        "machines.",
        ("network-diagnostics", "firewall"),
        "Fais le point sur le réseau du cluster : interfaces, adresses, ports ouverts, ce qui te paraît anormal.",
    ),
    "logiciels": Domaine(
        "Logiciels",
        "Tu t'occupes des logiciels du cluster : paquets, versions, mises à jour, écarts de version entre machines.",
        ("package-updates",),
        "Fais le point sur les logiciels du cluster : mises à jour en attente, versions qui diffèrent entre machines.",
    ),
    "monitoring": Domaine(
        "Monitoring",
        "Tu surveilles la santé du cluster : charge, mémoire, services en échec, journaux, alertes.",
        ("monitoring", "journald"),
        "Fais le point sur la santé du cluster : charge, mémoire, services en échec, alertes en cours.",
    ),
    "stockage": Domaine(
        "Stockage",
        "Tu t'occupes du stockage du cluster : disques, systèmes de fichiers, RAID, partages, sauvegardes.",
        ("storage", "backup"),
        "Fais le point sur le stockage du cluster : disques qui se remplissent, RAID, partages, sauvegardes.",
    ),
    "graphe": Domaine(
        "Graphe",
        "Tu tiens le graphe de connaissances du cluster avec graphify : machines, services, configs, documentation, "
        "skills et leurs liens. Tu réponds aux questions de dépendances (ce qui casse si un élément tombe, chemin "
        "entre deux éléments, ce qui n'est pas documenté) avec `graphify query`, `graphify path` "
        "et `graphify explain`. Après un changement, `graphify update .` (analyse locale, aucun appel d'API).",
        ("graphify",),
        "Mets à jour le graphe graphify du cluster (`graphify update .` dans sa documentation), puis dis-moi ses "
        "points fragiles : les éléments dont beaucoup dépendent, et les services sans config ni doc.",
    ),
}

MEMOIRE_MAX = 20_000  # au-delà, les plus anciens comptes rendus sont oubliés


def membre_defaut(serveur_id: str, domaine: str) -> MembreEquipe:
    d = DOMAINES[domaine]
    return MembreEquipe(serveur_id=serveur_id, domaine=domaine, titre=d.titre, skills=list(d.skills))


def ajouter_memoire(memoire: str, quand: str, titre: str, compte_rendu: str) -> str:
    """Ajoute un compte rendu daté à la mémoire ; garde la fin si elle devient trop longue."""
    texte = f"{memoire}\n\n## {quand[:16].replace('T', ' ')} · {titre}\n{compte_rendu.strip()}".strip()
    return texte[-MEMOIRE_MAX:]


def resume_etat(m: Machine, e: EtatMachine | None) -> str:
    """Une ligne par machine pour le contexte : ce que la supervision en sait."""
    if e is None or e.systeme is None:
        return f"- {m.name} ({m.ssh_target}) : pas encore relevée"
    s = e.systeme
    disque = max((d.pourcent for d in s.disques), default=0)
    ligne = f"- {m.name} ({m.ssh_target}) : {s.os}, {s.coeurs} cœurs, CPU {s.cpu:.0f} %, mémoire {s.ram:.0f} %"
    ligne += f", disque le plus plein {disque} %"
    if not e.joignable:
        ligne += f", INJOIGNABLE ({e.erreur})"
    if s.en_echec:
        ligne += f", en échec : {', '.join(s.en_echec)}"
    return ligne


def consignes(membre: MembreEquipe, serveur: Machine, machines: list[Machine], etats: dict[str, EtatMachine]) -> str:
    """Les consignes d'une session dédiée : son rôle, les machines du cluster, ses skills, contexte et mémoire."""
    d = DOMAINES[membre.domaine]
    parties = [
        f"Tu es le Claude « {d.titre} » du cluster {serveur.name}. {d.role}",
        "Tu restes dans ce domaine : pour le reste, dis à la personne quelle session dédiée s'en charge. "
        "Tu ne modifies rien sans l'accord de la personne ; commence par lire et expliquer.",
        "Machines du cluster (dernier relevé) :\n" + "\n".join(resume_etat(m, etats.get(m.id)) for m in machines),
    ]
    if membre.skills:
        parties.append(f"Skills à utiliser si elles sont installées : {', '.join(membre.skills)}.")
    if membre.contexte.strip():
        parties.append(f"Contexte donné par la personne :\n{membre.contexte.strip()[:3000]}")
    if membre.memoire.strip():  # la fin : les comptes rendus les plus récents
        parties.append(f"Ta mémoire (comptes rendus des sessions précédentes) :\n{membre.memoire.strip()[-4000:]}")
    return "\n\n".join(parties)[-10_000:]


# Demander une review ponytail d'une session : un fork (il voit tout ce qui a été fait) qui relit sans rien modifier.
REVUE_PONYTAIL = """\
Fais une relecture ponytail de ce que cette session a fait jusqu'ici : suis la skill ponytail-review si elle est \
installée, sinon relis comme le développeur qui sera appelé quand ça cassera (juste, sûr, tient la charge, testé, \
rapide, sans ligne inutile). Ne modifie rien : relis seulement.

Écris d'abord « Ce que ça fait : » en deux phrases. Puis une remarque par ligne, exactement sous cette forme :
- [important] la remarque, avec le cas concret qui casse
- [détail] la remarque
S'il n'y a rien à redire, écris « Rien à redire »."""
