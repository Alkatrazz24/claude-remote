"""Catalogue « Plugins et skills » : ce qui peut s'installer sur les machines, et où c'est installé.

- Skills et agents : gardés dans la base de l'app (écrits ici, ou importés d'une machine), puis copiés par SFTP
  dans le `~/.claude` du compte SSH, ou dans le `.claude` d'un dossier de projet choisi. Sur le nœud de contact,
  la copie est locale. La version et la description viennent de l'en-tête du fichier (`version:`,
  `description:`).
- Plugins : ceux que proposent les marchés connus de Claude Code sur le nœud de contact
  (`claude plugin list --json --available`), installés sur une machine par `claude plugin install`. Une
  installation qui demande une confirmation (plugin installé par une commande) n'est pas acceptée d'office :
  elle échoue, et se fait alors à la main dans le terminal.
- Où c'est installé : le `~/.claude` de chaque machine, plus les dossiers de projet où l'app a installé quelque
  chose, et `claude plugin list --json`. Rien d'autre n'est lu dans `~/.claude` (jamais les identifiants).
"""

from __future__ import annotations

import asyncio
import json
import re
import shlex
from pathlib import Path
from typing import Any

from .acces import AGENTS, SKILLS, AccesError, _lire, _noms, _sftp, chemin_atelier, executer
from .etat_claude import CLAUDE, claude_local
from .models import (
    DOSSIER_INSTALLATION,
    NOM_ATELIER,
    PLUGIN_ID,
    CatalogueElement,
    Installe,
    Inventaire,
    Machine,
    PluginDispo,
    PluginInstalle,
)
from .store import Store

MAISON = "~"  # le dossier d'un élément installé dans le ~/.claude du compte


def entete(contenu: str) -> dict[str, str]:
    """Les clés simples de l'en-tête YAML (`---` … `---`) : `nom: valeur`, y compris sous `metadata:`."""
    lignes = contenu.splitlines()
    if not lignes or lignes[0].strip() != "---":
        return {}
    out: dict[str, str] = {}
    for ligne in lignes[1:60]:
        if ligne.strip() == "---":
            break
        m = re.match(r"^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$", ligne)
        if m and m.group(2) and m.group(1) not in out:
            out[m.group(1)] = m.group(2).strip("'\"")[:300]
    return out


def element(genre: str, nom: str, contenu: str, source: str) -> CatalogueElement:
    e = entete(contenu)
    return CatalogueElement(
        genre=genre,
        nom=nom,
        contenu=contenu,
        source=source,
        description=e.get("description", ""),
        version=e.get("version"),
    )


SELECTION = Path(__file__).parent / "selection"
SOURCE_SELECTION = "claude-remote"


def semer_selection(store: Store) -> list[str]:
    """Met dans le catalogue les skills et agents choisis par claude-remote (`selection/skills/*/SKILL.md`,
    `selection/agents/*.md`).

    Un élément déjà semé n'est remis que si le dépôt en a une version plus récente, et seulement si la
    personne ne l'a ni retiré ni modifié depuis. Renvoie les noms ajoutés ou mis à jour."""
    semees = store.selection_semee()
    faits = []
    fichiers = [("skills", f.parent.name, f) for f in sorted(SELECTION.glob("skills/*/SKILL.md"))]
    fichiers += [("agents", f.stem, f) for f in sorted(SELECTION.glob("agents/*.md"))]
    for genre, nom, fichier in fichiers:
        e = element(genre, nom, fichier.read_text(encoding="utf-8"), SOURCE_SELECTION)
        version = e.version or "0"
        avant = semees.get((genre, e.nom))
        actuel = store.get_catalogue(genre, e.nom)
        if avant is not None and (
            _version(version) <= _version(avant) or actuel is None or actuel.source != SOURCE_SELECTION
        ):
            continue  # déjà là, retiré ou remplacé par la personne
        if avant is None and actuel is not None:
            store.marquer_semee(genre, e.nom, version)  # la personne a déjà le sien : on n'y touche pas
            continue
        store.put_catalogue(e)
        store.marquer_semee(genre, e.nom, version)
        faits.append(e.nom)
    return faits


def _version(v: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", v)[:4])


def verifier_dossier(dossier: str | None) -> str | None:
    if dossier is None or dossier == MAISON:
        return None
    if not re.fullmatch(DOSSIER_INSTALLATION, dossier) or ".." in dossier.split("/"):
        raise AccesError(f"dossier invalide : {dossier}")
    return dossier.rstrip("/") or "/"


def chemin(genre: str, nom: str, dossier: str | None) -> str:
    """Le fichier d'une skill ou d'un agent, dans le ~/.claude du compte (chemin relatif) ou dans un projet."""
    relatif = chemin_atelier(genre, nom)
    d = verifier_dossier(dossier)
    return relatif if d is None else f"{d.rstrip('/')}/{relatif}"


def _json(sortie: str, ouvrant: str) -> Any:
    """Le premier document JSON de la sortie (les avertissements éventuels avant sont ignorés)."""
    i = sortie.find(ouvrant)
    if i < 0:
        raise ValueError("pas de JSON")
    return json.JSONDecoder().raw_decode(sortie[i:])[0]


def lire_plugins(sortie: str) -> list[PluginInstalle]:
    out = []
    for p in _json(sortie, "["):
        if isinstance(p, dict) and isinstance(p.get("id"), str):
            out.append(
                PluginInstalle(id=p["id"], version=p.get("version"), scope=p.get("scope"), actif=p.get("enabled", True))
            )
    return out


def lire_disponibles(sortie: str) -> list[PluginDispo]:
    out = []
    for p in _json(sortie, "{").get("available", []):
        if isinstance(p, dict) and isinstance(p.get("pluginId"), str):
            out.append(
                PluginDispo(
                    id=p["pluginId"],
                    nom=str(p.get("name") or p["pluginId"].split("@")[0]),
                    description=str(p.get("description") or "")[:500],
                    marche=p.get("marketplaceName"),
                    version=p.get("version"),
                )
            )
    return out


def commande_plugin(plugin: str, dossier: str | None) -> str:
    """`claude plugin install` pour le compte, ou pour un projet (`--scope project`, lancé dans son dossier)."""
    if not re.fullmatch(PLUGIN_ID, plugin):
        raise AccesError(f"plugin invalide : {plugin}")
    d = verifier_dossier(dossier)
    install = f'{CLAUDE}; "$c" plugin install {plugin}'
    return install if d is None else f"cd {shlex.quote(d)} && {install} --scope project"


# --- par SSH --------------------------------------------------------------------------------


async def sortie_ssh(
    m: Machine, via: str | None, cle: Path, commande: str, known_hosts: Path | None, secondes: float = 300
) -> tuple[int | None, str]:
    async with executer(m, via, cle, commande, known_hosts) as proc:
        async with asyncio.timeout(secondes):
            sortie = await proc.stdout.read()
            await proc.wait()
    return proc.exit_status, sortie


async def inventaire_ssh(
    m: Machine, via: str | None, cle: Path, known_hosts: Path | None, dossiers: list[str]
) -> Inventaire:
    inv = Inventaire()
    async with _sftp(m, via, cle, known_hosts, 20) as sftp:
        for dossier in [MAISON, *dossiers]:
            base = "" if dossier == MAISON else f"{dossier.rstrip('/')}/"
            for nom in await _noms(sftp, base + SKILLS):
                if re.fullmatch(NOM_ATELIER, nom) and (texte := await _lire(sftp, f"{base}{SKILLS}/{nom}/SKILL.md")):
                    inv.skills.append(Installe(nom=nom, version=entete(texte).get("version"), dossier=dossier))
            for n in await _noms(sftp, base + AGENTS):
                nom = n.removesuffix(".md")
                if (
                    n.endswith(".md")
                    and re.fullmatch(NOM_ATELIER, nom)
                    and (texte := await _lire(sftp, f"{base}{AGENTS}/{n}"))
                ):
                    inv.agents.append(Installe(nom=nom, version=entete(texte).get("version"), dossier=dossier))
    try:
        code, sortie = await sortie_ssh(m, via, cle, f'{CLAUDE}; "$c" plugin list --json', known_hosts, 60)
        inv.plugins = lire_plugins(sortie) if code == 0 else []
        if code != 0:
            inv.erreur_plugins = f"claude plugin list a échoué (code {code})"
    except (ValueError, TimeoutError) as exc:
        inv.erreur_plugins = f"plugins illisibles : {exc or 'délai dépassé'}"
    return inv


# --- en local (nœud de contact) -------------------------------------------------------------


async def sortie_locale(args: list[str], secondes: float = 300, cwd: str | None = None) -> tuple[int | None, str]:
    exe = claude_local()
    if exe is None:
        raise AccesError("Claude Code n'est pas installé sur cette machine")
    proc = await asyncio.create_subprocess_exec(
        exe,
        *args,
        cwd=cwd,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), secondes)
    except TimeoutError:
        proc.kill()
        raise
    return proc.returncode, out.decode(errors="replace")


def _local(chemin_relatif_ou_absolu: str) -> Path:
    p = Path(chemin_relatif_ou_absolu)
    return p if p.is_absolute() else Path.home() / p


def _texte_local(p: Path) -> str | None:
    try:
        if not p.is_file() or p.stat().st_size > 256 * 1024:
            return None
        return p.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


async def inventaire_local(dossiers: list[str]) -> Inventaire:
    inv = Inventaire()
    for dossier in [MAISON, *dossiers]:
        base = Path.home() if dossier == MAISON else Path(dossier)
        sk, ag = base / SKILLS, base / AGENTS
        for d in sorted(sk.iterdir()) if sk.is_dir() else []:
            if re.fullmatch(NOM_ATELIER, d.name) and (texte := _texte_local(d / "SKILL.md")):
                inv.skills.append(Installe(nom=d.name, version=entete(texte).get("version"), dossier=dossier))
        for f in sorted(ag.iterdir()) if ag.is_dir() else []:
            if f.suffix == ".md" and re.fullmatch(NOM_ATELIER, f.stem) and (texte := _texte_local(f)):
                inv.agents.append(Installe(nom=f.stem, version=entete(texte).get("version"), dossier=dossier))
    try:
        code, sortie = await sortie_locale(["plugin", "list", "--json"], 60)
        inv.plugins = lire_plugins(sortie) if code == 0 else []
        if code != 0:
            inv.erreur_plugins = f"claude plugin list a échoué (code {code})"
    except (AccesError, ValueError, TimeoutError, OSError) as exc:
        inv.erreur_plugins = str(exc) or "délai dépassé"
    return inv


def lire_local(genre: str, nom: str) -> str | None:
    """Une skill ou un agent du ~/.claude de cette machine."""
    return _texte_local(_local(chemin(genre, nom, None)))


def ecrire_local(genre: str, nom: str, dossier: str | None, contenu: str) -> None:
    p = _local(chemin(genre, nom, dossier))
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(contenu, encoding="utf-8")
    except OSError as exc:
        raise AccesError(f"écriture impossible : {exc.strerror or exc}") from exc


async def plugins_disponibles() -> list[PluginDispo]:
    """Les plugins des marchés connus de Claude Code sur cette machine."""
    code, sortie = await sortie_locale(["plugin", "list", "--json", "--available"], 60)
    if code != 0:
        raise AccesError(f"claude plugin list a échoué (code {code})")
    return lire_disponibles(sortie)


async def ecrire_ssh(
    m: Machine, via: str | None, cle: Path, known_hosts: Path | None, fichier: str, contenu: str
) -> None:
    async with _sftp(m, via, cle, known_hosts, 20) as sftp:
        await sftp.makedirs(fichier.rpartition("/")[0], exist_ok=True)
        async with sftp.open(fichier, "wb") as f:
            await f.write(contenu.encode())


def derniere_ligne(sortie: str) -> str:
    lignes = [x.strip() for x in sortie.splitlines() if x.strip()]
    return lignes[-1][:200] if lignes else "sans message"
