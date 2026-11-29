"""API HTTP + WebSocket de claude-remote."""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import secrets
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any

import asyncssh
from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi import Path as FastPath
from fastapi.requests import Request
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import __version__, securite
from .acces import (
    Acces,
    AccesError,
    CanalSsh,
    ajouter_cle,
    cle_publique,
    commande_installation,
    consigne_atelier,
    dossier_personnel,
    ecrire_atelier,
    empreinte,
    executer,
    lire_atelier,
    lire_cles,
    lire_memoire,
    lire_services,
    poser_cle,
    poser_cle_par_rebond,
    rebond,
    retirer_cle,
    supprimer_atelier,
    terminal,
    verifier,
)
from .agents import composer, consigne_variante, extraire
from .catalogue import chemin as chemin_catalogue
from .catalogue import (
    commande_plugin,
    derniere_ligne,
    ecrire_local,
    ecrire_ssh,
    element,
    inventaire_local,
    inventaire_ssh,
    lire_local,
    plugins_disponibles,
    semer_selection,
    sortie_locale,
    sortie_ssh,
    verifier_dossier,
)
from .equipe import DOMAINES, REVUE_PONYTAIL, ajouter_memoire, consignes, membre_defaut
from .etat_claude import AccesLocalError, Action, Canal, commande_locale, commande_ssh, etat_local, lancer_local
from .manager import SessionError, SessionManager
from .models import (
    DOMAINE,
    NOM_ATELIER,
    NOM_CLE,
    PLUGIN_ID,
    ActionMiseAJour,
    AgentCommun,
    Alerte,
    Approval,
    ApprovalAnswer,
    Atelier,
    AtelierDemande,
    AtelierItem,
    AtelierTexte,
    Catalogue,
    CatalogueElement,
    CatalogueTexte,
    CleMachine,
    ClesLot,
    CleSsh,
    CleTexte,
    Cloture,
    DiagnosticSecurite,
    EntreeJournal,
    EtatMachine,
    Event,
    ForkCreate,
    InstallationLot,
    Inventaire,
    KeyInstall,
    Machine,
    MachineCheck,
    MachineCreate,
    MachineKind,
    MachineRole,
    MembreEquipe,
    MembreOuvrir,
    MembreReglages,
    MessageCreate,
    Mesure,
    PrincipalCreate,
    Reglages,
    ReglagesUpdate,
    ResultatInstallation,
    Securite,
    Services,
    Session,
    SessionCreate,
    SessionKind,
    SessionNode,
    SessionStatus,
    Sourdine,
    Tache,
    TacheCreate,
    TacheUpdate,
    TacheVue,
    Variante,
    VarianteDemande,
    VarianteTexte,
    VerificationSecurite,
)
from .systeme import (
    LIBELLES,
    PERIODES,
    Supervision,
    executeur_ssh,
    reduire,
    script_conteneur,
    script_journaux,
    script_mises_a_jour,
    script_redemarrage,
    script_service,
)
from .taches import Planificateur

# Au-delà, une installation lancée depuis l'interface est arrêtée (secondes).
DUREE_INSTALLATION = 30 * 60.0

# Les éléments de l'atelier qui portent un nom (la documentation, elle, est unique).
GENRE = r"^(agents|skills)$"


def create_app(
    manager: SessionManager,
    token: str | None = None,
    web_dir: str | Path | None = None,
    acces: Acces | None = None,
    supervision: Supervision | None = None,
    surveiller: float | None = None,
    planifier: float | None = 30,
) -> FastAPI:
    """`token` : mot de passe local de l'interface. Vide = pas d'authentification
    (uniquement pour le développement ; le service installé en définit toujours un).
    `web_dir` : l'interface construite (`web/dist`), servie à la racine si elle existe.
    `acces` : la commande ssh et la clé de l'app, pour poser la clé et verifier les machines.
    `supervision` : qui lit l'état des machines et lance les actions (par défaut : par SSH avec `acces`).
    `surveiller` : intervalle en secondes de la relève de toutes les machines ; None = pas de relève.
    `planifier` : intervalle en secondes du planificateur des tâches répétitives ; None = pas de planificateur."""

    store = manager.store
    if supervision is None and acces is not None:
        supervision = Supervision(store, executeur_ssh(store, acces.cle, acces.known_hosts), manager.bus.publish)
    planificateur = Planificateur(store, manager)

    @contextlib.asynccontextmanager
    async def cycle(_: FastAPI) -> AsyncIterator[None]:
        boucles = []
        if supervision is not None and surveiller:
            boucles.append(asyncio.create_task(supervision.boucle(surveiller)))
        if planifier:
            boucles.append(asyncio.create_task(planificateur.boucle(planifier)))
        yield
        for b in boucles:
            b.cancel()

    app = FastAPI(title="claude-remote", version=__version__, lifespan=cycle)
    semer_selection(store)  # les skills choisies par claude-remote, dans le catalogue dès le départ

    def check(given: str | None) -> bool:
        return token is None or (given is not None and secrets.compare_digest(given, token))

    async def auth(authorization: Annotated[str | None, Header()] = None) -> None:
        given = authorization.removeprefix("Bearer ").strip() if authorization else None
        if not check(given):
            raise HTTPException(401, "mot de passe manquant ou incorrect")

    @app.exception_handler(SessionError)
    async def session_error(_: Request, exc: SessionError) -> JSONResponse:
        return JSONResponse({"detail": exc.message}, status_code=exc.code)

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        # `auth` dit à l'interface s'il faut demander le mot de passe ; il ne révèle rien d'autre.
        return {"status": "ok", "version": __version__, "auth": token is not None}

    api = [Depends(auth)]

    @app.get("/api/machines", dependencies=api)
    async def list_machines() -> list[Machine]:
        return store.list_machines()

    @app.post("/api/machines", status_code=201, dependencies=api)
    async def add_machine(data: MachineCreate) -> Machine:
        if store.get_machine(data.id):
            raise HTTPException(409, f"la machine {data.id} existe déjà")
        if data.role is MachineRole.RELAY and data.kind is not None and not data.ssh_target:
            raise HTTPException(422, "indique comment joindre la machine : utilisateur@hôte")
        if data.parent_id is not None:
            parent = store.get_machine(data.parent_id)
            if parent is None or parent.kind is not MachineKind.SERVEUR:
                raise HTTPException(422, f"{data.parent_id} n'est pas un serveur connu")
            if data.kind is not MachineKind.NOEUD:
                raise HTTPException(422, "seul un nœud se rattache à un serveur")
        elif data.kind is MachineKind.NOEUD:
            raise HTTPException(422, "un nœud se rattache à un serveur")
        return store.add_machine(Machine(**data.model_dump()))

    @app.delete("/api/machines/{machine_id}", status_code=204, dependencies=api)
    async def delete_machine(machine_id: str) -> None:
        m = _machine(machine_id)
        if m.role is MachineRole.CONTACT:
            raise HTTPException(409, "le nœud de contact ne se retire pas")
        if any(x.parent_id == machine_id for x in store.list_machines()):
            raise HTTPException(409, f"des nœuds sont rattachés à {machine_id} : retire-les d'abord")
        if any(s.machine_id == machine_id for s in store.list_sessions()):
            raise HTTPException(409, f"des sessions ont tourné sur {machine_id} : elle reste pour l'historique")
        store.delete_machine(machine_id)

    def _machine(machine_id: str) -> Machine:
        m = store.get_machine(machine_id)
        if m is None:
            raise HTTPException(404, f"machine inconnue : {machine_id}")
        return m

    def _acces() -> Acces:
        if acces is None:
            raise HTTPException(503, "accès SSH non configuré sur ce serveur")
        return acces

    @app.post("/api/machines/{machine_id}/test", dependencies=api)
    async def test_machine(machine_id: str) -> MachineCheck:
        m = _machine(machine_id)
        if m.role is MachineRole.CONTACT:  # cette machine : Claude Code se regarde en local
            r = await etat_local(__version__)
            store.set_machine_seen(m.id, r.claude_code, r.claude_connecte)
            return r
        r = await verifier(_acces().ssh, m, rebond(m, store.get_machine))
        if r.ok:
            # La version n'est gardée que si claude-remote est là aussi : c'est elle qui dit « machine prête »
            # (et cache le bouton Installer), même quand Claude Code était installé avant.
            store.set_machine_seen(m.id, r.claude_code if r.claude_remote else None, r.claude_connecte)
        return r

    @app.get("/api/cle", dependencies=api)
    async def get_cle() -> dict[str, str]:
        """La clé publique SSH de l'app, à ajouter soi-même dans ~/.ssh/authorized_keys d'une machine."""
        return {"publique": cle_publique(_acces().cle)}

    @app.post("/api/machines/{machine_id}/cle", status_code=204, dependencies=api)
    async def install_key(machine_id: str, data: KeyInstall) -> None:
        m, a = _machine(machine_id), _acces()
        if m.role is MachineRole.CONTACT:
            raise HTTPException(409, "le nœud de contact n'a pas besoin de clé")
        via = rebond(m, store.get_machine)
        try:
            if data.password is not None:
                await poser_cle(m, via, data.password, a.cle, a.known_hosts)
            elif via:
                await poser_cle_par_rebond(m, via, a.cle, a.known_hosts)
            else:
                raise HTTPException(422, "mot de passe requis : cette machine n'a pas de serveur par où passer")
        except AccesError as exc:
            raise HTTPException(502, str(exc)) from exc

    # Clés SSH : celle de l'app, et une banque de clés publiques à installer ou retirer sur les machines.
    @app.get("/api/cles", dependencies=api)
    async def get_cles() -> dict[str, Any]:
        pub = cle_publique(_acces().cle)
        return {"app": {"publique": pub, "empreinte": empreinte(pub)}, "banque": store.cles()}

    @app.put("/api/cles/{nom}", dependencies=api)
    async def put_cle(nom: Annotated[str, FastPath(pattern=NOM_CLE)], data: CleTexte) -> CleSsh:
        if nom == "app":
            raise HTTPException(422, "« app » est réservé à la clé de l'app")
        try:
            return store.put_cle(CleSsh(nom=nom, publique=data.publique.strip(), empreinte=empreinte(data.publique)))
        except AccesError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.delete("/api/cles/{nom}", status_code=204, dependencies=api)
    async def delete_cle(nom: str) -> None:
        if not store.delete_cle(nom):
            raise HTTPException(404, f"clé inconnue : {nom}")

    def _cle(nom: str) -> CleSsh:
        c = next((c for c in store.cles() if c.nom == nom), None)
        if c is None:
            raise HTTPException(404, f"clé inconnue : {nom}")
        return c

    def _machine_ssh(machine_id: str) -> Machine:
        m = _machine(machine_id)
        if m.role is MachineRole.CONTACT:
            raise HTTPException(409, "le nœud de contact est ton poste : ses clés se gèrent sur place")
        return m

    @app.get("/api/machines/{machine_id}/cles", dependencies=api)
    async def get_cles_machine(machine_id: str) -> list[CleMachine]:
        """Les clés de ~/.ssh/authorized_keys de la machine, reconnues (app, banque) ou non."""
        m, a = _machine_ssh(machine_id), _acces()
        try:
            lignes = await lire_cles(m, rebond(m, store.get_machine), a.cle, a.known_hosts)
        except AccesError as exc:
            raise HTTPException(502, str(exc)) from exc
        connues = {cle_publique(a.cle).split()[1]: "app"} | {c.publique.split()[1]: c.nom for c in store.cles()}
        cles = []
        for ligne in lignes:
            mots = ligne.split()
            i = next((n for n, x in enumerate(mots) if x.startswith(("ssh-", "ecdsa-", "sk-"))), None)
            if i is None or i + 1 >= len(mots):
                continue  # ligne illisible : ignorée
            pub = " ".join(mots[i : i + 2])
            with contextlib.suppress(AccesError):
                cles.append(
                    CleMachine(
                        empreinte=empreinte(pub),
                        type=mots[i],
                        commentaire=" ".join(mots[i + 2 :]),
                        nom=connues.get(mots[i + 1]),
                    )
                )
        return cles

    async def _sur_machines(
        lot: ClesLot, action: Callable[[Machine, str | None], Awaitable[None]]
    ) -> list[ResultatInstallation]:
        limite = asyncio.Semaphore(8)

        async def une(machine_id: str) -> ResultatInstallation:
            async with limite:
                try:
                    m = _machine_ssh(machine_id)
                    await action(m, rebond(m, store.get_machine))
                    return ResultatInstallation(machine_id=machine_id, ok=True)
                except (AccesError, HTTPException) as exc:
                    detail = exc.detail if isinstance(exc, HTTPException) else str(exc)
                    return ResultatInstallation(machine_id=machine_id, ok=False, erreur=str(detail))

        return list(await asyncio.gather(*(une(i) for i in dict.fromkeys(lot.machines))))

    @app.post("/api/cles/{nom}/installer", dependencies=api)
    async def installer_cle(nom: str, lot: ClesLot) -> list[ResultatInstallation]:
        c, a = _cle(nom), _acces()
        return await _sur_machines(lot, lambda m, via: ajouter_cle(m, via, a.cle, c.publique, a.known_hosts))

    @app.post("/api/cles/{nom}/retirer", dependencies=api)
    async def retirer_cle_api(nom: str, lot: ClesLot) -> list[ResultatInstallation]:
        c, a = _cle(nom), _acces()
        return await _sur_machines(lot, lambda m, via: retirer_cle(m, via, a.cle, c.publique, a.known_hosts))

    @app.get("/api/machines/{machine_id}/services", dependencies=api)
    async def get_services(machine_id: str) -> Services:
        """Services systemd, conteneurs et ports en écoute de la machine, en lecture seule."""
        m, a = _machine(machine_id), _acces()
        if m.role is MachineRole.CONTACT:
            raise HTTPException(409, "le nœud de contact se regarde directement")
        try:
            return await lire_services(m, rebond(m, store.get_machine), a.cle, a.known_hosts)
        except AccesError as exc:
            raise HTTPException(502, str(exc)) from exc

    # Atelier d'une machine : ses agents, skills et sa documentation Claude Code, lus et écrits par SFTP.
    def _atelier(machine_id: str) -> tuple[Machine, Acces, str | None]:
        m, a = _machine(machine_id), _acces()
        if m.role is MachineRole.CONTACT:
            raise HTTPException(409, "l'atelier du nœud de contact se gère dans son propre ~/.claude")
        return m, a, rebond(m, store.get_machine)

    @contextlib.contextmanager
    def _ssh_502() -> Any:
        try:
            yield
        except AccesError as exc:
            raise HTTPException(502, str(exc)) from exc

    @app.get("/api/machines/{machine_id}/atelier", dependencies=api)
    async def get_atelier(machine_id: str) -> Atelier:
        m, a, via = _atelier(machine_id)
        with _ssh_502():
            return await lire_atelier(m, via, a.cle, a.known_hosts)

    @app.get("/api/machines/{machine_id}/memoire", dependencies=api)
    async def get_memoire(machine_id: str) -> list[AtelierItem]:
        """La mémoire de Claude Code sur la machine, en lecture seule."""
        m, a, via = _atelier(machine_id)
        with _ssh_502():
            return await lire_memoire(m, via, a.cle, a.known_hosts)

    @app.put("/api/machines/{machine_id}/atelier/documentation", status_code=204, dependencies=api)
    async def put_documentation(machine_id: str, data: AtelierTexte) -> None:
        m, a, via = _atelier(machine_id)
        with _ssh_502():
            await ecrire_atelier(m, via, a.cle, "documentation", None, data.contenu, a.known_hosts)

    @app.put("/api/machines/{machine_id}/atelier/{genre}/{nom}", status_code=204, dependencies=api)
    async def put_atelier(
        machine_id: str,
        genre: Annotated[str, FastPath(pattern=GENRE)],
        nom: Annotated[str, FastPath(pattern=NOM_ATELIER)],
        data: AtelierTexte,
    ) -> None:
        m, a, via = _atelier(machine_id)
        with _ssh_502():
            await ecrire_atelier(m, via, a.cle, genre, nom, data.contenu, a.known_hosts)

    @app.delete("/api/machines/{machine_id}/atelier/{genre}/{nom}", status_code=204, dependencies=api)
    async def delete_atelier(
        machine_id: str,
        genre: Annotated[str, FastPath(pattern=GENRE)],
        nom: Annotated[str, FastPath(pattern=NOM_ATELIER)],
    ) -> None:
        m, a, via = _atelier(machine_id)
        with _ssh_502():
            await supprimer_atelier(m, via, a.cle, genre, nom, a.known_hosts)

    @app.post("/api/machines/{machine_id}/atelier/demande", status_code=201, dependencies=api)
    async def demande_atelier(machine_id: str, data: AtelierDemande) -> Session:
        """Ouvre une session sur la machine, dont le Claude modifie l'élément ; ses écritures passent par
        le garde-fou, et l'accord demandé montre le changement."""
        m, a, via = _atelier(machine_id)
        if data.genre != "documentation" and not data.nom:
            raise HTTPException(422, "nom manquant")
        with _ssh_502():
            maison = await dossier_personnel(m, via, a.cle, a.known_hosts)
            prompt = consigne_atelier(data.genre, data.nom, data.consigne, maison)
        quoi = data.nom if data.genre != "documentation" else "CLAUDE.md"
        return await manager.create(
            SessionCreate(
                kind=SessionKind.INDEPENDENT,
                machine_id=m.id,
                prompt=prompt,
                title=f"Atelier : {quoi}"[:120],
                cwd=maison,
                on_node=True,
            )
        )

    # Catalogue « Plugins et skills » : la banque de l'app, ce qui est installé où, l'installation en lot.
    @app.get("/api/catalogue", dependencies=api)
    async def get_catalogue() -> Catalogue:
        try:
            plugins, erreur = await plugins_disponibles(), None
        except (AccesError, ValueError, TimeoutError, OSError) as exc:
            plugins, erreur = [], str(exc) or "délai dépassé"
        return Catalogue(elements=store.list_catalogue(), plugins=plugins, erreur_plugins=erreur)

    @app.put("/api/catalogue/{genre}/{nom}", dependencies=api)
    async def put_catalogue(
        genre: Annotated[str, FastPath(pattern=GENRE)],
        nom: Annotated[str, FastPath(pattern=NOM_ATELIER)],
        data: CatalogueTexte,
    ) -> CatalogueElement:
        return store.put_catalogue(element(genre, nom, data.contenu, data.source))

    @app.delete("/api/catalogue/{genre}/{nom}", status_code=204, dependencies=api)
    async def delete_catalogue(
        genre: Annotated[str, FastPath(pattern=GENRE)], nom: Annotated[str, FastPath(pattern=NOM_ATELIER)]
    ) -> None:
        if not store.delete_catalogue(genre, nom):
            raise HTTPException(404, f"{genre}/{nom} n'est pas dans le catalogue")

    @app.post("/api/catalogue/{genre}/{nom}/importer/{machine_id}", dependencies=api)
    async def importer_catalogue(
        genre: Annotated[str, FastPath(pattern=GENRE)],
        nom: Annotated[str, FastPath(pattern=NOM_ATELIER)],
        machine_id: str,
    ) -> CatalogueElement:
        """Ajoute au catalogue une skill ou un agent du ~/.claude d'une machine."""
        m = _machine(machine_id)
        with _ssh_502():
            if m.role is MachineRole.CONTACT:
                texte = lire_local(genre, nom)
            else:
                a = _acces()
                atelier = await lire_atelier(m, rebond(m, store.get_machine), a.cle, a.known_hosts)
                items = atelier.agents if genre == "agents" else atelier.skills
                texte = next((i.contenu for i in items if i.nom == nom), None)
        if texte is None:
            raise HTTPException(404, f"{genre}/{nom} est introuvable sur {m.id}")
        return store.put_catalogue(element(genre, nom, texte, m.id))

    @app.get("/api/machines/{machine_id}/inventaire", dependencies=api)
    async def get_inventaire(machine_id: str) -> Inventaire:
        """Skills et agents (dans le ~/.claude du compte et les dossiers où l'app a installé), et plugins."""
        m = _machine(machine_id)
        dossiers = store.dossiers_installation(m.id)
        if m.role is MachineRole.CONTACT:
            return await inventaire_local(dossiers)
        a = _acces()
        with _ssh_502():
            return await inventaire_ssh(m, rebond(m, store.get_machine), a.cle, a.known_hosts, dossiers)

    async def _installer_sur(m: Machine, lot: InstallationLot, contenu: str | None) -> ResultatInstallation:
        try:
            dossier = verifier_dossier(lot.dossier)
            if lot.genre == "plugins":
                if m.role is MachineRole.CONTACT:
                    args = ["plugin", "install", lot.nom, *(["--scope", "project"] if dossier else [])]
                    code, sortie = await sortie_locale(args, cwd=dossier)
                else:
                    a = _acces()
                    commande = commande_plugin(lot.nom, dossier)
                    code, sortie = await sortie_ssh(m, rebond(m, store.get_machine), a.cle, commande, a.known_hosts)
                if code != 0:
                    return ResultatInstallation(machine_id=m.id, ok=False, erreur=derniere_ligne(sortie))
            else:
                assert contenu is not None
                fichier = chemin_catalogue(lot.genre, lot.nom, dossier)
                if m.role is MachineRole.CONTACT:
                    ecrire_local(lot.genre, lot.nom, dossier, contenu)
                else:
                    a = _acces()
                    await ecrire_ssh(m, rebond(m, store.get_machine), a.cle, a.known_hosts, fichier, contenu)
                if dossier:
                    store.add_installation(m.id, dossier)
        except (AccesError, TimeoutError, OSError, HTTPException) as exc:
            detail = exc.detail if isinstance(exc, HTTPException) else str(exc) or "délai dépassé"
            return ResultatInstallation(machine_id=m.id, ok=False, erreur=str(detail))
        return ResultatInstallation(machine_id=m.id, ok=True)

    @app.post("/api/catalogue/installer", dependencies=api)
    async def installer_lot(lot: InstallationLot) -> list[ResultatInstallation]:
        """Installe une skill, un agent (depuis le catalogue) ou un plugin sur chaque machine, en parallèle ;
        le résultat dit, machine par machine, ce qui a marché."""
        contenu = None
        if lot.genre == "plugins":
            if not re.fullmatch(PLUGIN_ID, lot.nom):
                raise HTTPException(422, f"plugin invalide : {lot.nom}")
        else:
            e = store.get_catalogue(lot.genre, lot.nom)
            if e is None:
                raise HTTPException(404, f"{lot.genre}/{lot.nom} n'est pas dans le catalogue")
            contenu = e.contenu
        machines = [_machine(i) for i in dict.fromkeys(lot.machines)]
        limite = asyncio.Semaphore(8)

        async def une(m: Machine) -> ResultatInstallation:
            async with limite:
                return await _installer_sur(m, lot, contenu)

        return list(await asyncio.gather(*(une(m) for m in machines)))

    # Agents communs (les agents du catalogue) et leurs variantes par serveur.
    def _commun(nom: str) -> CatalogueElement:
        e = store.get_catalogue("agents", nom)
        if e is None:
            raise HTTPException(404, f"l'agent {nom} n'est pas dans le catalogue")
        return e

    def _variante(nom: str, serveur: str) -> Variante:
        v = next((v for a, v in store.variantes(nom) if v.serveur == serveur), None)
        if v is None:
            raise HTTPException(404, f"pas de variante de {nom} pour {serveur}")
        return v

    def _cibles(serveur: str, noeuds: bool) -> list[str]:
        return [serveur, *([m.id for m in store.list_machines() if m.parent_id == serveur] if noeuds else [])]

    async def _poser(nom: str, ids: list[str], contenu: str) -> list[ResultatInstallation]:
        lot = InstallationLot(genre="agents", nom=nom, machines=ids)
        return list(await asyncio.gather(*(_installer_sur(_machine(i), lot, contenu) for i in ids)))

    @app.get("/api/agents", dependencies=api)
    async def list_agents() -> list[AgentCommun]:
        par_agent: dict[str, list[Variante]] = {}
        for agent, v in store.variantes():
            par_agent.setdefault(agent, []).append(v)
        return [
            AgentCommun(
                nom=e.nom,
                description=e.description,
                version=e.version,
                contenu=e.contenu,
                variantes=par_agent.get(e.nom, []),
            )
            for e in store.list_catalogue()
            if e.genre == "agents"
        ]

    @app.put("/api/agents/{nom}/variantes/{serveur}", dependencies=api)
    async def put_variante(
        nom: Annotated[str, FastPath(pattern=NOM_ATELIER)], serveur: str, data: VarianteTexte
    ) -> list[ResultatInstallation]:
        """Enregistre la variante et la pose sur le serveur (et ses nœuds si demandé) : agent commun + indications."""
        commun, m = _commun(nom), _machine(serveur)
        ancienne = next((v for a, v in store.variantes(nom) if v.serveur == m.id), None)
        v = store.put_variante(nom, Variante(serveur=m.id, consignes=data.consignes, noeuds=data.noeuds))
        res = await _poser(nom, _cibles(m.id, v.noeuds), composer(commun.contenu, m.id, v.consignes))
        if ancienne and ancienne.noeuds and not v.noeuds:  # les nœuds reviennent à l'agent commun
            res += await _poser(nom, _cibles(m.id, True)[1:], commun.contenu)
        return res

    @app.delete("/api/agents/{nom}/variantes/{serveur}", dependencies=api)
    async def delete_variante(
        nom: Annotated[str, FastPath(pattern=NOM_ATELIER)], serveur: str
    ) -> list[ResultatInstallation]:
        """Retire la variante : le serveur (et ses nœuds) reviennent à l'agent commun."""
        commun, v = _commun(nom), _variante(nom, serveur)
        store.delete_variante(nom, serveur)
        return await _poser(nom, _cibles(serveur, v.noeuds), commun.contenu)

    @app.post("/api/agents/{nom}/appliquer", dependencies=api)
    async def appliquer_agent(nom: Annotated[str, FastPath(pattern=NOM_ATELIER)]) -> list[ResultatInstallation]:
        """Après un changement de l'agent commun : repose chaque variante, qui en hérite."""
        commun, res = _commun(nom), []
        for _, v in store.variantes(nom):
            res += await _poser(nom, _cibles(v.serveur, v.noeuds), composer(commun.contenu, v.serveur, v.consignes))
        return res

    @app.post("/api/agents/{nom}/variantes/{serveur}/relire", dependencies=api)
    async def relire_variante(nom: Annotated[str, FastPath(pattern=NOM_ATELIER)], serveur: str) -> Variante:
        """Reprend les indications depuis le fichier du serveur (après une modification par son Claude)."""
        _commun(nom)
        m = _machine(serveur)
        with _ssh_502():
            if m.role is MachineRole.CONTACT:
                texte = lire_local("agents", nom)
            else:
                a = _acces()
                atelier = await lire_atelier(m, rebond(m, store.get_machine), a.cle, a.known_hosts)
                texte = next((i.contenu for i in atelier.agents if i.nom == nom), None)
        consignes = extraire(texte or "")
        if consignes is None:
            raise HTTPException(404, f"le fichier de {nom} sur {m.id} n'a pas de section de variante")
        ancienne = next((v for a, v in store.variantes(nom) if v.serveur == m.id), None)
        return store.put_variante(
            nom, Variante(serveur=m.id, consignes=consignes, noeuds=bool(ancienne and ancienne.noeuds))
        )

    @app.post("/api/agents/{nom}/variantes/{serveur}/demande", status_code=201, dependencies=api)
    async def demande_variante(
        nom: Annotated[str, FastPath(pattern=NOM_ATELIER)], serveur: str, data: VarianteDemande
    ) -> Session:
        """Ouvre une session sur le serveur, dont le Claude modifie les indications de la variante dans le fichier
        de l'agent ; l'écriture passe par le garde-fou, et l'accord demandé montre le changement."""
        _variante(nom, serveur)
        m = _machine(serveur)
        if m.role is MachineRole.CONTACT:
            maison = str(Path.home())
        else:
            a = _acces()
            with _ssh_502():
                maison = await dossier_personnel(m, rebond(m, store.get_machine), a.cle, a.known_hosts)
        chemin = f"{maison.rstrip('/')}/{chemin_catalogue('agents', nom, None)}"
        return await manager.create(
            SessionCreate(
                kind=SessionKind.INDEPENDENT,
                machine_id=m.id,
                prompt=consigne_variante(nom, m.id, chemin, data.consigne),
                title=f"Agent {nom} · {m.id}"[:120],
                cwd=maison,
                on_node=m.role is not MachineRole.CONTACT,
            )
        )

    # --- supervision : état des machines, historique, alertes, journal des actions -----------
    def _supervision() -> Supervision:
        if supervision is None:
            raise HTTPException(503, "accès SSH non configuré sur ce serveur")
        return supervision

    def _supervisee(machine_id: str) -> tuple[Supervision, Machine]:
        sup, m = _supervision(), _machine(machine_id)
        if m.role is MachineRole.CONTACT:
            raise HTTPException(409, "le nœud de contact n'est pas lu par SSH")
        if not m.ssh_target:
            raise HTTPException(409, f"{m.name} n'a pas de cible SSH")
        return sup, m

    @app.get("/api/etats", dependencies=api)
    async def get_etats() -> list[EtatMachine]:
        """Dernier état connu de chaque machine supervisée (relevé en continu par le serveur)."""
        ids = {m.id for m in store.list_machines()}  # pas celles retirées depuis leur dernière lecture
        return [e for e in _supervision().etats.values() if e.machine_id in ids]

    @app.get("/api/machines/{machine_id}/systeme", dependencies=api)
    async def get_systeme(machine_id: str) -> EtatMachine:
        """Lit la machine tout de suite, en lecture seule."""
        sup, m = _supervisee(machine_id)
        return await sup.lire(m)

    @app.get("/api/machines/{machine_id}/mesures", dependencies=api)
    async def get_mesures(
        machine_id: str, periode: Annotated[str, Query(pattern="^(1h|24h|7j)$")] = "1h"
    ) -> list[Mesure]:
        _machine(machine_id)
        depuis = (datetime.now(UTC) - PERIODES[periode]).isoformat(timespec="seconds")
        return reduire(store.mesures(machine_id, depuis))

    @app.get("/api/alertes", dependencies=api)
    async def get_alertes() -> list[Alerte]:
        return _supervision().alertes()

    @app.post("/api/alertes/{alerte_id:path}/sourdine", status_code=204, dependencies=api)
    async def mettre_sourdine(alerte_id: Annotated[str, FastPath(max_length=300)], data: Sourdine) -> None:
        fin = datetime.now(UTC) + timedelta(hours=data.heures)
        store.mettre_sourdine(alerte_id, fin.isoformat(timespec="seconds"))

    @app.delete("/api/alertes/{alerte_id:path}/sourdine", status_code=204, dependencies=api)
    async def lever_sourdine(alerte_id: Annotated[str, FastPath(max_length=300)]) -> None:
        store.mettre_sourdine(alerte_id, None)

    @app.get("/api/journal", dependencies=api)
    async def get_journal(
        machine: str | None = None, limite: Annotated[int, Query(ge=1, le=1000)] = 200
    ) -> list[EntreeJournal]:
        """Les actions lancées sur les machines, la plus récente d'abord."""
        return store.journal(limite, machine)

    @app.get("/api/machines/{machine_id}/journaux", dependencies=api)
    async def get_journaux(
        machine_id: str,
        unite: Annotated[str | None, Query(max_length=128)] = None,
        lignes: Annotated[int, Query(ge=1, le=2000)] = 200,
    ) -> dict[str, str]:
        """Les dernières lignes de journalctl (d'un service, ou de toute la machine), en lecture seule."""
        sup, m = _supervisee(machine_id)
        try:
            script = script_journaux(unite, lignes)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        with _ssh_502():
            _, sortie = await sup.executer(m, script, 30)
        return {"sortie": sortie}

    def _lancer(machine_id: str, action: str, script: Callable[[], str]) -> EntreeJournal:
        sup, m = _supervisee(machine_id)
        try:
            texte = script()
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return sup.tache(m, "admin", action, texte)

    @app.post("/api/machines/{machine_id}/services/{nom}/{action}", status_code=202, dependencies=api)
    async def action_service(
        machine_id: str, nom: str, action: Annotated[str, FastPath(pattern="^(restart|start|stop)$")]
    ) -> EntreeJournal:
        """Démarre, arrête ou redémarre un service systemd ; l'action est suivie dans le journal."""
        return _lancer(machine_id, f"{LIBELLES[action]} {nom}", lambda: script_service(action, nom))

    @app.post("/api/machines/{machine_id}/conteneurs/{nom}/{action}", status_code=202, dependencies=api)
    async def action_conteneur(
        machine_id: str, nom: str, action: Annotated[str, FastPath(pattern="^(restart|start|stop)$")]
    ) -> EntreeJournal:
        return _lancer(machine_id, f"{LIBELLES[action]} le conteneur {nom}", lambda: script_conteneur(action, nom))

    @app.post("/api/machines/{machine_id}/redemarrer", status_code=202, dependencies=api)
    async def redemarrer(machine_id: str, heure: Annotated[str | None, Query(max_length=5)] = None) -> EntreeJournal:
        """Redémarre la machine, tout de suite ou à l'heure dite (HH:MM, heure de la machine)."""
        quand = f" à {heure}" if heure else ""
        return _lancer(machine_id, f"Redémarrer la machine{quand}", lambda: script_redemarrage(heure))

    @app.post("/api/machines/{machine_id}/mises-a-jour", status_code=202, dependencies=api)
    async def mettre_a_jour(machine_id: str, data: ActionMiseAJour) -> EntreeJournal:
        quoi = "de sécurité" if data.securite_seulement else "des paquets"
        return _lancer(
            machine_id, f"Installer les mises à jour {quoi}", lambda: script_mises_a_jour(data.securite_seulement)
        )

    # --- équipe Claude : sessions dédiées par domaine, clôture, review ponytail --------------
    def _membre(serveur_id: str, domaine: str) -> tuple[Machine, MembreEquipe]:
        serveur = _machine(serveur_id)
        if serveur.kind is not MachineKind.SERVEUR:
            raise HTTPException(409, "l'équipe Claude vit sur un serveur")
        connus = {(m.serveur_id, m.domaine): m for m in store.membres()}
        return serveur, connus.get((serveur_id, domaine)) or membre_defaut(serveur_id, domaine)

    # --- tâches d'un environnement : maintenant, répétitives, en attente… -------------------
    @app.get("/api/env/{serveur_id}/taches", dependencies=api)
    async def get_taches(serveur_id: str) -> list[TacheVue]:
        return planificateur.vues(serveur_id)

    @app.post("/api/env/{serveur_id}/taches", status_code=201, dependencies=api)
    async def post_tache(serveur_id: str, data: TacheCreate) -> Tache:
        """Crée la tâche ; « maintenant » et « repetitive » partent tout de suite."""
        return await planificateur.creer(serveur_id, data)

    @app.patch("/api/taches/{tache_id}", dependencies=api)
    async def patch_tache(tache_id: str, data: TacheUpdate) -> Tache:
        return planificateur.modifier(tache_id, data)

    @app.delete("/api/taches/{tache_id}", status_code=204, dependencies=api)
    async def delete_tache(tache_id: str) -> None:
        planificateur.supprimer(tache_id)

    @app.post("/api/taches/{tache_id}/lancer", status_code=201, dependencies=api)
    async def lancer_tache(tache_id: str) -> Session:
        return await planificateur.lancer(tache_id)

    @app.get("/api/equipe", dependencies=api)
    async def get_equipe() -> list[MembreEquipe]:
        """Pour chaque serveur, ses sessions dédiées (réseau, logiciels, monitoring, stockage)."""
        connus = {(m.serveur_id, m.domaine): m for m in store.membres()}
        return [
            connus.get((srv.id, d)) or membre_defaut(srv.id, d)
            for srv in store.list_machines()
            if srv.kind is MachineKind.SERVEUR
            for d in DOMAINES
        ]

    @app.put("/api/equipe/{serveur_id}/{domaine}", dependencies=api)
    async def put_membre(
        serveur_id: str, domaine: Annotated[str, FastPath(pattern=DOMAINE)], data: MembreReglages
    ) -> MembreEquipe:
        _, m = _membre(serveur_id, domaine)
        return store.put_membre(m.model_copy(update=data.model_dump(exclude_none=True)))

    @app.post("/api/equipe/{serveur_id}/{domaine}/ouvrir", dependencies=api)
    async def ouvrir_membre(
        serveur_id: str, domaine: Annotated[str, FastPath(pattern=DOMAINE)], data: MembreOuvrir
    ) -> Session:
        """Ouvre la session dédiée (ou reprend celle qui est ouverte) ; `message` lui est envoyé."""
        serveur, m = _membre(serveur_id, domaine)
        actuelle = store.get_session(m.session_id) if m.session_id else None
        if actuelle is not None and actuelle.status is not SessionStatus.DONE:
            return await manager.send(actuelle.id, data.message) if data.message else actuelle
        membres = [serveur, *(x for x in store.list_machines() if x.parent_id == serveur.id)]
        etats = supervision.etats if supervision else {}
        s = await manager.create(
            SessionCreate(
                kind=SessionKind.INDEPENDENT,
                machine_id=serveur.id,
                title=f"{m.titre} · {serveur.name}",
                prompt=data.message or DOMAINES[domaine].premier,
                reglages=Reglages(consignes=consignes(m, serveur, membres, etats)),
            )
        )
        store.put_membre(m.model_copy(update={"session_id": s.id}))
        return s

    @app.post("/api/sessions/{session_id}/clore", dependencies=api)
    async def clore_session(session_id: str, data: Cloture) -> Session:
        """Clôt la session (et ses sous-sessions, ou les rattache à sa parente) ; le compte rendu peut aller dans
        la mémoire d'un membre de l'équipe Claude de son serveur."""
        s = manager.get(session_id)
        dedie = next((m for m in store.membres() if m.session_id == session_id), None)
        cible = dedie.domaine if dedie else data.memoire
        if cible:  # vérifié avant de clore : une erreur ne laisse pas la session à moitié close
            m = store.get_machine(s.machine_id)
            serveur_id = (
                dedie.serveur_id if dedie else (m.id if m and m.kind is MachineKind.SERVEUR else m and m.parent_id)
            )
            if not serveur_id:
                raise HTTPException(
                    409, "cette session ne tourne pas dans un cluster : pas d'équipe où garder le compte rendu"
                )
            _, membre = _membre(serveur_id, cible)
        close = await manager.clore(session_id, data.compte_rendu, data.enfants)
        if cible and data.compte_rendu.strip():
            memoire = ajouter_memoire(membre.memoire, close.updated_at or "", s.title, data.compte_rendu)
            store.put_membre(membre.model_copy(update={"memoire": memoire}))
        return close

    @app.post("/api/sessions/{session_id}/review", status_code=201, dependencies=api)
    async def review_session(session_id: str) -> Session:
        """Une review ponytail de la session : un fork qui relit tout ce qu'elle a fait, sans rien modifier."""
        s = manager.get(session_id)
        return await manager.fork(
            session_id, ForkCreate(title=f"Review ponytail · {s.title}"[:120], prompt=REVUE_PONYTAIL)
        )

    # --- sécurité : diagnostic d'une machine par Claude, en lecture seule ------------------------
    @app.get("/api/securite", dependencies=api)
    async def get_securite() -> Securite:
        return Securite(
            verifications=[
                VerificationSecurite(id=k, titre=v.titre, detail=v.consigne) for k, v in securite.VERIFICATIONS.items()
            ],
            agent=securite.AGENT,
            skills=list(securite.SKILLS),
        )

    @app.post("/api/securite/diagnostic", status_code=201, dependencies=api)
    async def diagnostic_securite(data: DiagnosticSecurite) -> Session:
        """Ouvre une session de diagnostic sur la machine choisie. Sur un nœud qui a Claude Code, Claude tourne sur
        le nœud lui-même : depuis son serveur, chaque commande passerait par SSH et demanderait un accord."""
        m = _machine(data.machine_id)
        choix = list(dict.fromkeys(data.verifications))
        return await manager.create(
            SessionCreate(
                kind=SessionKind.INDEPENDENT,
                machine_id=m.id,
                title=f"{securite.TITRE} · {m.name}"[:120],
                prompt=securite.premier_message(m, choix, data.message),
                on_node=m.kind is MachineKind.NOEUD and bool(m.claude_code_version),
                reglages=Reglages(consignes=securite.consignes(m, choix)),
            )
        )

    @app.get("/api/sessions", dependencies=api)
    async def list_sessions() -> list[Session]:
        return store.list_sessions()

    @app.get("/api/sessions/tree", dependencies=api)
    async def session_tree() -> list[SessionNode]:
        return manager.tree()

    @app.post("/api/sessions", status_code=201, dependencies=api)
    async def create_session(data: SessionCreate) -> Session:
        return await manager.create(data)

    @app.post("/api/principal", dependencies=api)
    async def setup_principal(data: PrincipalCreate, response: Response) -> Session:
        """Met en place la session principale (sur le nœud de contact), ou renvoie celle déjà ouverte (200)."""
        session, cree = await manager.principal(data)
        response.status_code = 201 if cree else 200
        return session

    @app.post("/api/app", dependencies=api)
    async def setup_app(response: Response) -> Session:
        """Ouvre la session « Claude Remote » (dans le dépôt, sur le nœud de contact), ou renvoie celle déjà ouverte."""
        session, cree = await manager.app()
        response.status_code = 201 if cree else 200
        return session

    @app.get("/api/sessions/{session_id}", dependencies=api)
    async def get_session(session_id: str) -> Session:
        return manager.get(session_id)

    @app.delete("/api/sessions/{session_id}", dependencies=api)
    async def delete_session(session_id: str) -> dict[str, list[str]]:
        """Supprime la session et ses descendantes ; renvoie les identifiants supprimés."""
        return {"supprimees": manager.delete(session_id)}

    @app.get("/api/sessions/{session_id}/events", dependencies=api)
    async def list_events(session_id: str, after: Annotated[int, Query(ge=0)] = 0) -> list[Event]:
        manager.get(session_id)
        return store.list_events(session_id, after)

    @app.post("/api/sessions/{session_id}/messages", status_code=202, dependencies=api)
    async def send_message(session_id: str, data: MessageCreate) -> Session:
        return await manager.send(session_id, data.text)

    @app.patch("/api/sessions/{session_id}/reglages", dependencies=api)
    async def regler_session(session_id: str, data: ReglagesUpdate) -> Session:
        """Change le modèle ou l'effort d'une session à tout moment ; vaut à partir du message suivant."""
        return await manager.regler(session_id, data)

    @app.post("/api/sessions/{session_id}/fork", status_code=201, dependencies=api)
    async def fork_session(session_id: str, data: ForkCreate) -> Session:
        return await manager.fork(session_id, data)

    @app.get("/api/approvals", dependencies=api)
    async def list_approvals(pending: bool = False) -> list[Approval]:
        return store.list_approvals(pending_only=pending)

    @app.post("/api/approvals/{approval_id}", dependencies=api)
    async def answer_approval(approval_id: int, data: ApprovalAnswer) -> Approval:
        return await manager.decide(approval_id, data.decision, data.reglages)

    @app.websocket("/ws")
    async def live(ws: WebSocket, t: Annotated[str | None, Query()] = None) -> None:
        # Un navigateur ne peut pas poser d'en-tête sur un WebSocket : le mot de passe passe en paramètre.
        if not check(t):
            await ws.close(code=4401)
            return
        await ws.accept()
        queue = manager.bus.subscribe()
        try:
            while True:
                getter = asyncio.create_task(queue.get())
                closer = asyncio.create_task(ws.receive_text())
                done, pending = await asyncio.wait({getter, closer}, return_when=asyncio.FIRST_COMPLETED)
                for p in pending:
                    p.cancel()
                if closer in done:
                    closer.result()  # lève WebSocketDisconnect si le client est parti
                    continue
                await ws.send_json(getter.result())
        except WebSocketDisconnect:
            pass
        finally:
            manager.bus.unsubscribe(queue)

    def _refus_ssh(t: str | None, machine_id: str, local: bool = False) -> tuple[int, str] | None:
        """Pourquoi un canal SSH vers cette machine est refusé, ou None. `local` : l'action peut aussi tourner
        sur le nœud de contact lui-même (installer Claude Code, s'y connecter), jamais un shell libre."""
        m = store.get_machine(machine_id)
        if not check(t):
            return (4401, "mot de passe manquant ou incorrect")
        if m is None:
            return (4404, f"machine inconnue : {machine_id}")
        if m.role is MachineRole.CONTACT:
            return None if local else (4409, "le nœud de contact n'est pas joint par SSH")
        if acces is None:
            return (4503, "accès SSH non configuré sur ce serveur")
        return None

    @app.websocket("/ws/installer/{machine_id}")
    async def installer_ssh(
        ws: WebSocket,
        machine_id: str,
        t: Annotated[str | None, Query()] = None,
        conteneur: bool = False,
        dossier: Annotated[str | None, Query(max_length=200)] = None,
    ) -> None:
        """Installe claude-remote sur la machine (mode relais, sur l'hôte ou en conteneur), sans interaction :
        root, ou sudo sans mot de passe. La sortie arrive en texte ; la fin ferme le canal (1000 si réussi,
        4500 et le code de sortie sinon, 4502 si la machine est injoignable)."""
        await ws.accept()
        refus = _refus_ssh(t, machine_id)
        m = store.get_machine(machine_id)
        if refus is not None or m is None or acces is None:
            code, motif = refus or (4500, "erreur")
            await ws.close(code=code, reason=motif)
            return
        try:
            commande = commande_installation(conteneur, dossier or None)
            async with executer(m, rebond(m, store.get_machine), acces.cle, commande, acces.known_hosts) as proc:
                statut: int | None = None
                with contextlib.suppress(WebSocketDisconnect, OSError, asyncssh.Error, TimeoutError):
                    # Une installation bloquée (réseau coupé pendant un téléchargement) ne garde pas le canal ouvert
                    # pour toujours : au-delà, elle est arrêtée et dite en échec.
                    async with asyncio.timeout(DUREE_INSTALLATION):
                        while data := await proc.stdout.read(4096):
                            await ws.send_text(data)
                        await proc.wait()
                        statut = proc.exit_status
        except AccesError as exc:
            await ws.close(code=4502, reason=str(exc).encode()[:120].decode(errors="ignore"))
            return
        with contextlib.suppress(RuntimeError):
            if statut == 0:
                await ws.close(code=1000, reason="installé")
            elif statut is None:
                await ws.close(code=4500, reason="l'installation n'a pas abouti (arrêtée ou trop longue)")
            else:
                await ws.close(code=4500, reason=f"l'installation a échoué (code {statut})")

    async def _pont(ws: WebSocket, canal: Canal) -> None:
        """Relie le terminal du navigateur au programme, jusqu'à ce que l'un des deux s'arrête."""

        async def descendre() -> None:  # machine → navigateur
            while data := await canal.lire():
                await ws.send_text(data)

        async def monter() -> None:  # navigateur → machine
            while True:
                msg = json.loads(await ws.receive_text())
                if msg.get("type") == "input" and isinstance(msg.get("data"), str):
                    canal.ecrire(msg["data"])
                elif msg.get("type") == "resize":
                    canal.taille(int(msg["cols"]), int(msg["rows"]))

        taches = [asyncio.create_task(descendre()), asyncio.create_task(monter())]
        done, pending = await asyncio.wait(taches, return_when=asyncio.FIRST_COMPLETED)
        for tache in pending:
            tache.cancel()
        for tache in done:
            # Navigateur parti, message mal formé ou connexion SSH coupée : on ferme simplement.
            fin = (WebSocketDisconnect, ValueError, LookupError, TypeError, OSError, asyncssh.Error)
            with contextlib.suppress(*fin):
                tache.result()

    async def _fin_action(ws: WebSocket, canal: Canal, action: Action) -> None:
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(5):
                code = await canal.attendre()
                with contextlib.suppress(RuntimeError):
                    if code == 0:
                        await ws.close(code=1000, reason="terminé")
                    else:
                        quoi = "la connexion" if action is Action.CONNEXION else "l'installation"
                        await ws.close(code=4500, reason=f"{quoi} n'a pas abouti (code {code})")
                return
        with contextlib.suppress(RuntimeError):
            await ws.close(code=1000, reason="session terminée")

    @app.websocket("/ws/terminal/{machine_id}")
    async def terminal_ssh(
        ws: WebSocket,
        machine_id: str,
        t: Annotated[str | None, Query()] = None,
        cols: Annotated[int, Query(ge=10, le=500)] = 80,
        rows: Annotated[int, Query(ge=4, le=200)] = 24,
        action: Action | None = None,
    ) -> None:
        """Terminal de secours : un shell sur la machine, par SSH avec la clé de l'app ; ou, avec `action`,
        `claude auth login` (connexion avec l'abonnement) ou l'installateur de Claude Code, y compris sur le
        nœud de contact, en local. Le navigateur envoie `{"type": "input", "data": …}` ou
        `{"type": "resize", "cols": …, "rows": …}` ; il reçoit la sortie du terminal en texte. Une erreur ferme
        le canal avec un code 4xxx et son motif ; une action finie, avec 1000 si elle a réussi, 4500 sinon."""
        await ws.accept()  # accepté d'abord, pour que le motif d'un refus arrive au navigateur
        refus = _refus_ssh(t, machine_id, local=action is not None)
        m = store.get_machine(machine_id)
        if refus is not None or m is None:
            code, motif = refus or (4500, "erreur")
            await ws.close(code=code, reason=motif)
            return
        try:
            if m.role is MachineRole.CONTACT and action is not None:
                async with lancer_local(commande_locale(action), (cols, rows)) as canal:
                    await _pont(ws, canal)
                    await _fin_action(ws, canal, action)
                return
            assert acces is not None  # vérifié par _refus_ssh
            commande = commande_ssh(action) if action is not None else None
            async with terminal(
                m, rebond(m, store.get_machine), acces.cle, acces.known_hosts, (cols, rows), commande=commande
            ) as proc:
                canal_ssh = CanalSsh(proc)
                await _pont(ws, canal_ssh)
                if action is not None:
                    await _fin_action(ws, canal_ssh, action)
                    return
        except (AccesError, AccesLocalError, OSError) as exc:
            with contextlib.suppress(RuntimeError):
                await ws.close(code=4502, reason=str(exc).encode()[:120].decode(errors="ignore"))  # 123 octets au plus
            return
        with contextlib.suppress(RuntimeError):
            await ws.close(code=1000, reason="session terminée")

    if web_dir is not None and Path(web_dir, "index.html").is_file():
        # Monté en dernier : les routes /api et /ws gardent la priorité.
        app.mount("/", StaticFiles(directory=web_dir, html=True), name="web")
    return app
