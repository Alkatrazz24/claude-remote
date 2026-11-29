"""Tâches d'un environnement et leur planificateur.

Une tâche appartient à un environnement (un serveur et ses nœuds) et se range dans une catégorie : « maintenant »
part à sa création, « repetitive » repart toute seule à intervalle régulier, « attente » et les catégories de la
personne se lancent à la main. Chaque exécution est une session neuve (contexte vide, donc peu de tokens), avec le
modèle et l'effort choisis pour la tâche ; ses tokens sont comptés par exécution et au total.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta

from .manager import SessionError, SessionManager
from .models import (
    REPETITIVE,
    Execution,
    MachineKind,
    Reglages,
    Session,
    SessionCreate,
    SessionKind,
    SessionStatus,
    Tache,
    TacheCreate,
    TacheUpdate,
    TacheVue,
)
from .store import Store

log = logging.getLogger(__name__)

BRIEF = (
    "Tâche « {titre} » de l'environnement {serveur}{rythme}.\n\n{consigne}\n\n"
    "Fais-la sans t'étendre : la personne suit les tokens de chaque tâche. Termine par une ou deux lignes de "
    "bilan : « OK » si tout va bien, sinon ce qui ne va pas et ce que tu proposes."
)
OCCUPEE = (SessionStatus.RUNNING, SessionStatus.WAITING_APPROVAL)
HISTORIQUE = 10  # exécutions montrées par tâche


def _iso(d: datetime) -> str:
    return d.astimezone(UTC).isoformat(timespec="seconds")


class Planificateur:
    def __init__(self, store: Store, manager: SessionManager) -> None:
        self.store = store
        self.manager = manager

    # --- lecture --------------------------------------------------------------------
    def vues(self, serveur_id: str) -> list[TacheVue]:
        tokens = self.store.tokens()
        par_tache: dict[str, list[Session]] = {}
        for s in self.store.list_sessions():
            if s.tache_id:
                par_tache.setdefault(s.tache_id, []).append(s)
        vues = []
        for t in self.store.taches(serveur_id):
            runs = par_tache.get(t.id, [])[::-1]  # list_sessions suit l'ordre de création
            vues.append(
                TacheVue(
                    **t.model_dump(),
                    executions=[
                        Execution(session_id=s.id, status=s.status, created_at=s.created_at, tokens=tokens.get(s.id, 0))
                        for s in runs[:HISTORIQUE]
                    ],
                    tokens=sum(tokens.get(s.id, 0) for s in runs),
                )
            )
        return vues

    def get(self, tache_id: str) -> Tache:
        t = self.store.get_tache(tache_id)
        if t is None:
            raise SessionError(404, f"tâche inconnue : {tache_id}")
        return t

    # --- écriture -------------------------------------------------------------------
    async def creer(self, serveur_id: str, data: TacheCreate) -> Tache:
        serveur = self.store.get_machine(serveur_id)
        if serveur is None or serveur.kind is not MachineKind.SERVEUR:
            raise SessionError(404, f"environnement inconnu : {serveur_id}")
        self._dans_env(serveur_id, data.machine_id)
        _verifier_rythme(data.categorie, data.intervalle_min)
        creee = _iso(datetime.now(UTC))
        t = Tache(id=uuid.uuid4().hex[:12], serveur_id=serveur_id, creee_le=creee, **data.model_dump())
        self.store.put_tache(t)
        if t.categorie in ("maintenant", REPETITIVE):  # une répétitive part tout de suite, puis à intervalle
            await self.lancer(t.id)
        return self.get(t.id)

    def modifier(self, tache_id: str, data: TacheUpdate) -> Tache:
        t = self.get(tache_id)
        t = t.model_copy(update=data.model_dump(include=data.model_fields_set))
        _verifier_rythme(t.categorie, t.intervalle_min)
        if t.categorie != REPETITIVE:
            t.prochaine = None
        elif t.prochaine is None or "intervalle_min" in data.model_fields_set:
            t.prochaine = _iso(datetime.now(UTC) + timedelta(minutes=t.intervalle_min or 0))
        return self.store.put_tache(t)

    def supprimer(self, tache_id: str) -> None:
        if not self.store.delete_tache(tache_id):
            raise SessionError(404, f"tâche inconnue : {tache_id}")

    async def lancer(self, tache_id: str, maintenant: datetime | None = None) -> Session:
        """Une exécution : une session neuve sur la machine de la tâche. L'exécution précédente restée ouverte
        (Claude a fini son tour) est close ; une exécution encore au travail bloque la suivante."""
        t = self.get(tache_id)
        serveur = self.store.get_machine(t.serveur_id)
        runs = [s for s in self.store.list_sessions() if s.tache_id == t.id and s.status is not SessionStatus.DONE]
        # shortcut: vérifier puis créer sans verrou ; un clic « Lancer » pile pendant le tour du planificateur peut
        # donner deux exécutions. Sans gravité pour une seule personne ; un asyncio.Lock par tâche sinon.
        if any(s.status in OCCUPEE for s in runs):
            raise SessionError(409, f"« {t.titre} » tourne déjà : attends la fin de l'exécution en cours")
        for s in runs:
            await self.manager.clore(s.id, "Close au départ de l'exécution suivante de la tâche.")
        if t.categorie == REPETITIVE:
            depart = maintenant or datetime.now(UTC)
            t.prochaine = _iso(depart + timedelta(minutes=t.intervalle_min or 0))
            self.store.put_tache(t)
        rythme = f", toutes les {t.intervalle_min} min" if t.categorie == REPETITIVE else ""
        nom = serveur.name if serveur else t.serveur_id
        prompt = BRIEF.format(titre=t.titre, serveur=nom, rythme=rythme, consigne=t.consigne)
        return await self.manager.create(
            SessionCreate(
                kind=SessionKind.INDEPENDENT,
                machine_id=t.machine_id,
                prompt=prompt,
                title=f"Tâche · {t.titre}"[:120],
                reglages=Reglages(model=t.model, effort=t.effort),
            ),
            tache_id=t.id,
        )

    # --- planification ----------------------------------------------------------------
    async def tick(self, maintenant: datetime | None = None) -> list[str]:
        """Lance les tâches répétitives arrivées à échéance ; renvoie les sessions lancées."""
        maintenant = maintenant or datetime.now(UTC)
        lancees = []
        for t in self.store.taches():
            if t.categorie != REPETITIVE or not t.actif or not t.prochaine:
                continue
            if datetime.fromisoformat(t.prochaine) > maintenant:
                continue
            try:
                lancees.append((await self.lancer(t.id, maintenant)).id)
            except SessionError as e:  # encore au travail, machine retirée… : on retente au tour suivant
                log.info("tâche %s non lancée : %s", t.id, e.message)
        return lancees

    async def boucle(self, intervalle: float = 30) -> None:
        while True:
            try:
                await self.tick()
            except Exception:  # une tâche ratée ne doit pas arrêter les suivantes
                log.exception("planificateur des tâches")
            await asyncio.sleep(intervalle)

    def _dans_env(self, serveur_id: str, machine_id: str) -> None:
        m = self.store.get_machine(machine_id)
        if m is None or (m.id != serveur_id and m.parent_id != serveur_id):
            raise SessionError(400, f"{machine_id} n'est pas une machine de cet environnement")


def _verifier_rythme(categorie: str, intervalle_min: int | None) -> None:
    if categorie == REPETITIVE and not intervalle_min:
        raise SessionError(400, "une tâche répétitive a besoin d'un intervalle (en minutes)")
