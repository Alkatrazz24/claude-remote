"""Gestionnaire de sessions : l'arbre, les états, et qui fait tourner quoi."""

from __future__ import annotations

import asyncio
import contextlib
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .models import (
    ACTIVE_STATUSES,
    Approval,
    ApprovalDecision,
    EventType,
    ForkCreate,
    Machine,
    MachineKind,
    MachineRole,
    PrincipalCreate,
    ReglagesUpdate,
    Session,
    SessionCreate,
    SessionKind,
    SessionNode,
    SessionStatus,
)
from .relay import ssh_destination
from .runner import Runner, TurnRequest
from .store import Store, now

LAUNCH = "launch"  # lancer une sous-session (jalon 4)
TOOL = "tool"  # utiliser un outil que le garde-fou ne laisse pas passer seul (jalon 5)

SUB_BRIEF = (
    "Consigne de l'orchestrateur (session « {parent} ») :\n{prompt}\n\n"
    "Tu es une sous-session de claude-remote. Quand tu as fini, appelle une seule fois l'outil "
    "return_result avec un résumé court de ce que tu as trouvé ou fait."
)


PRINCIPAL_BRIEF = (
    "Fais le point : avec list_sessions, liste les machines (serveurs et leurs nœuds) et les sessions en cours, "
    "en signalant celles qui attendent un accord ou ont échoué. Puis attends mes consignes : chaque tâche "
    "sur une machine passera par une sous-session que je validerai."
)

APP_BRIEF = (
    "Présente-toi en deux phrases : la session Claude Remote, qui ne s'occupe que de claude-remote. "
    "Puis dis-moi la version installée (git log -1 --oneline) et si graphify et ponytail sont disponibles."
)
# Le dépôt de claude-remote : le dossier de travail de la session « Claude Remote » (son CLAUDE.md, ses skills).
DEPOT = Path(__file__).resolve().parents[3]


class SessionError(Exception):
    """Demande refusée. `code` donne le statut HTTP à renvoyer."""

    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class EventBus:
    """Diffuse ce qui change (événements, états) à toutes les interfaces connectées."""

    def __init__(self) -> None:
        self._queues: set[asyncio.Queue[dict[str, Any]]] = set()

    def subscribe(self) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=1000)
        self._queues.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[dict[str, Any]]) -> None:
        self._queues.discard(q)

    def publish(self, message: dict[str, Any]) -> None:
        for q in list(self._queues):
            with contextlib.suppress(asyncio.QueueFull):  # un client trop lent rate des messages, il recharge
                q.put_nowait(message)


RunnerFor = Callable[[Machine], Runner]


class SessionManager:
    def __init__(self, store: Store, runner_for: RunnerFor, bus: EventBus | None = None) -> None:
        self.store = store
        self.runner_for = runner_for
        self.bus = bus or EventBus()
        self._tasks: set[asyncio.Task[None]] = set()
        # Messages pour une session occupée (résultat d'une sous-session…), remis à la fin de son tour.
        self._inbox: dict[str, list[tuple[str, dict[str, Any]]]] = {}
        # Demandes d'accord d'outil en attente : le tour de Claude est suspendu sur ce futur.
        self._waiting: dict[int, asyncio.Future[ApprovalDecision]] = {}

    def recover(self) -> None:
        """Au démarrage : un tour coupé par l'arrêt du serveur ne reprendra pas tout seul."""
        for approval in self.store.list_approvals(pending_only=True):
            if approval.kind == TOOL:
                self.store.decide_approval(approval.id, ApprovalDecision.DENIED, by="serveur redémarré")
        for s in self.store.list_sessions():
            if s.status in (SessionStatus.RUNNING, SessionStatus.WAITING_APPROVAL):
                self.store.add_event(s.id, EventType.ERROR, {"message": "Tour interrompu : le serveur a redémarré."})
                self.store.update_session(s.id, status=SessionStatus.ERROR)

    # --- lecture --------------------------------------------------------------------
    def get(self, session_id: str) -> Session:
        s = self.store.get_session(session_id)
        if s is None:
            raise SessionError(404, f"session inconnue : {session_id}")
        return s

    def tree(self) -> list[SessionNode]:
        activite = self.store.activite()
        tokens = self.store.tokens()
        attente: dict[str, int] = {}
        for a in self.store.list_approvals(pending_only=True):
            attente[a.session_id] = attente.get(a.session_id, 0) + 1
        nodes: dict[str, SessionNode] = {}
        for s in self.store.list_sessions():
            agents, skills, outils = activite.get(s.id, ([], [], 0))
            nodes[s.id] = SessionNode(
                **s.model_dump(),
                agents=agents,
                skills=skills,
                outils=outils,
                en_attente=attente.get(s.id, 0),
                tokens=tokens.get(s.id, 0),
            )
        roots: list[SessionNode] = []
        for node in nodes.values():
            parent = nodes.get(node.parent_id) if node.parent_id else None
            (parent.children if parent else roots).append(node)
        return roots

    # --- création -------------------------------------------------------------------
    async def create(self, data: SessionCreate, tache_id: str | None = None) -> Session:
        """`tache_id` : la session est une exécution de cette tâche d'environnement."""
        machine = self.store.get_machine(data.machine_id)
        if machine is None:
            raise SessionError(404, f"machine inconnue : {data.machine_id}")
        parent = self.get(data.parent_id) if data.parent_id else None

        if data.kind is SessionKind.FORK:
            if parent is None:
                raise SessionError(400, "un fork a besoin d'une session parente")
            return await self.fork(parent.id, ForkCreate(prompt=data.prompt, title=data.title))
        if data.kind is SessionKind.SUB and parent is None:
            raise SessionError(400, "une sous-session a besoin d'une session parente")
        if data.kind in (SessionKind.PRINCIPAL, SessionKind.INDEPENDENT, SessionKind.APP) and parent is not None:
            raise SessionError(400, f"une session « {data.kind.value} » n'a pas de parent")
        if data.kind in (SessionKind.PRINCIPAL, SessionKind.APP) and self._ouverte(data.kind) is not None:
            raise SessionError(409, f"une session « {data.kind.value} » est déjà ouverte")
        runs_on = self._runs_on(machine, data.on_node)

        session = self.store.add_session(
            Session(
                id=_new_id(),
                title=data.title or _title_from(data.prompt),
                kind=data.kind,
                machine_id=machine.id,
                parent_id=parent.id if parent else None,
                cwd=data.cwd,
                permission_mode=data.permission_mode,
                status=SessionStatus.WAITING_INPUT,
                runs_on=runs_on,
                reglages=data.reglages,
                tache_id=tache_id,
                created_at=now(),
            )
        )
        self._publish_session(session)
        await self._start_turn(session, data.prompt)
        return self.get(session.id)

    async def principal(self, data: PrincipalCreate) -> tuple[Session, bool]:
        """Met en place la session principale sur le nœud de contact, ou renvoie celle déjà ouverte.
        Renvoie (session, créée)."""
        ouverte = self._ouverte(SessionKind.PRINCIPAL)
        if ouverte is not None:
            return ouverte, False
        contact = next((m for m in self.store.list_machines() if m.role is MachineRole.CONTACT), None)
        if contact is None:
            raise SessionError(409, "pas de nœud de contact : la session principale n'a pas où tourner")
        cree = await self.create(
            SessionCreate(
                kind=SessionKind.PRINCIPAL,
                machine_id=contact.id,
                prompt=data.prompt or PRINCIPAL_BRIEF,
                title="Session principale",
                cwd=data.cwd or str(Path.home()),  # le nœud de contact, c'est cette machine (Windows compris)
                reglages=data.reglages,
            )
        )
        return cree, True

    async def app(self) -> tuple[Session, bool]:
        """La session « Claude Remote » : sur le nœud de contact, dans le dépôt de claude-remote, avec ses skills et
        son CLAUDE.md. Renvoie celle déjà ouverte, sinon la crée. Renvoie (session, créée)."""
        ouverte = self._ouverte(SessionKind.APP)
        if ouverte is not None:
            return ouverte, False
        contact = next((m for m in self.store.list_machines() if m.role is MachineRole.CONTACT), None)
        if contact is None:
            raise SessionError(409, "pas de nœud de contact : la session Claude Remote n'a pas où tourner")
        cree = await self.create(
            SessionCreate(
                kind=SessionKind.APP,
                machine_id=contact.id,
                prompt=APP_BRIEF,
                title="Claude Remote",
                cwd=str(DEPOT if (DEPOT / "CLAUDE.md").is_file() else Path.home()),
            )
        )
        return cree, True

    def _runs_on(self, machine: Machine, on_node: bool) -> str | None:
        """Où tourne Claude pour une session sur `machine` : sur un nœud, par défaut son serveur (qui agit par SSH)."""
        if machine.kind is not MachineKind.NOEUD or not machine.parent_id or on_node:
            return None
        if self.store.get_machine(machine.parent_id) is None:
            raise SessionError(409, f"le serveur {machine.parent_id} du nœud {machine.id} est introuvable")
        return machine.parent_id

    async def fork(self, parent_id: str, data: ForkCreate) -> Session:
        parent = self.get(parent_id)
        if parent.sdk_session_id is None:
            raise SessionError(409, "rien à forker : la session parente n'a encore rien échangé")
        session = self.store.add_session(
            Session(
                id=_new_id(),
                title=data.title or f"Fork de {parent.title}"[:120],
                kind=SessionKind.FORK,
                machine_id=parent.machine_id,  # l'historique SDK vit sur la machine du parent
                parent_id=parent.id,
                cwd=parent.cwd,
                permission_mode=parent.permission_mode,
                status=SessionStatus.WAITING_INPUT,
                fork_point=self.store.count_events(parent.id),
                runs_on=parent.runs_on,  # même endroit que le parent
                reglages=parent.reglages,
                created_at=now(),
            )
        )
        self._publish_session(session)
        if data.prompt:
            await self._start_turn(session, data.prompt)
        return self.get(session.id)

    # --- conversation ---------------------------------------------------------------
    async def send(self, session_id: str, text: str) -> Session:
        session = self.get(session_id)
        if session.status is SessionStatus.RUNNING:
            raise SessionError(409, "Claude travaille déjà sur cette session, attends la fin du tour")
        if session.status is SessionStatus.WAITING_APPROVAL:
            raise SessionError(409, "une demande d'accord attend ta réponse")
        if session.status is SessionStatus.DONE:
            raise SessionError(409, "session terminée")
        await self._start_turn(session, text)
        return self.get(session.id)

    async def regler(self, session_id: str, data: ReglagesUpdate) -> Session:
        """Change le modèle ou l'effort à tout moment, même pendant un tour : le changement vaut à partir du
        message suivant (chaque tour relance Claude Code en reprenant la même conversation)."""
        session = self.get(session_id)
        if session.status is SessionStatus.DONE:
            raise SessionError(409, "session terminée")
        avant = session.reglages
        apres = avant.model_copy(update=data.model_dump(include=data.model_fields_set))
        if (apres.model, apres.effort) == (avant.model, avant.effort):
            return session
        session = self.store.update_session(session_id, reglages=apres)
        await self._emit(session_id, EventType.REGLAGES, {"model": apres.model, "effort": apres.effort})
        self._publish_session(session)
        return session

    # --- orchestration (jalon 4) ---------------------------------------------------
    async def propose_subsession(
        self,
        parent_id: str,
        machine_id: str,
        cwd: str,
        prompt: str,
        title: str,
        model: str | None = None,
        effort: str | None = None,
    ) -> str:
        """Outil de l'orchestrateur : rien n'est lancé sans l'accord de l'utilisateur."""
        parent = self.get(parent_id)
        if self.store.get_machine(machine_id) is None:
            known = ", ".join(m.id for m in self.store.list_machines())
            return f"Machine inconnue : {machine_id!r}. Machines disponibles : {known}."
        if not prompt.strip():
            return "La consigne est vide : précise ce que la sous-session doit faire."
        details: dict[str, Any] = {"machine_id": machine_id, "cwd": cwd or parent.cwd, "prompt": prompt.strip()}
        details["title"] = (title.strip() or _title_from(prompt))[:120]
        # Modèle et effort choisis par l'orchestrateur pour cette tâche ; sinon ceux de la session principale.
        choix = _reglages_sures(model, effort)
        details["model"] = choix.model if "model" in choix.model_fields_set else parent.reglages.model
        details["effort"] = choix.effort if "effort" in choix.model_fields_set else parent.reglages.effort
        approval = self.store.add_approval(parent_id, LAUNCH, details)
        await self._emit(parent_id, EventType.LAUNCH_REQUEST, {"approval_id": approval.id, **details})
        return (
            f"Proposition n°{approval.id} envoyée à l'utilisateur : « {details['title']} » sur {machine_id}. "
            "Rien n'est lancé tant qu'il n'a pas accepté. Tu recevras le résultat de la sous-session "
            "dans cette conversation, ou un message s'il refuse. Termine ton tour en attendant."
        )

    async def list_sessions(self) -> str:
        lines = [
            f"- {s.id} · {s.title} · {s.kind.value} · {s.machine_id} · {s.status.value}"
            + (f" · parent {s.parent_id}" if s.parent_id else "")
            for s in self.store.list_sessions()
        ]
        machines = ", ".join(_decrire(m) for m in self.store.list_machines())
        return f"Machines : {machines}\nSessions :\n" + ("\n".join(lines) or "(aucune)")

    async def return_result(self, session_id: str, summary: str) -> str:
        s = self.get(session_id)
        if s.kind is not SessionKind.SUB or s.parent_id is None:
            return "Seule une sous-session peut renvoyer un résultat."
        if not summary.strip():
            return "Le résumé est vide."
        if self.store.has_event(session_id, EventType.RESULT):
            return "Résultat déjà renvoyé : il n'est transmis qu'une seule fois."
        await self._emit(session_id, EventType.RESULT, {"summary": summary.strip()})
        await self._deliver(
            s.parent_id,
            f"Résultat de la sous-session « {s.title} » ({s.machine_id}) :\n{summary.strip()}",
            {"from_session": s.id, "kind": "result"},
        )
        return "Résultat transmis à la session principale. Tu peux terminer."

    async def request_permission(
        self, session_id: str, tool_name: str, tool_input: dict[str, Any], reason: str
    ) -> bool:
        """Garde-fou : l'outil attend la réponse de l'utilisateur. Rien ne s'exécute sans elle."""
        details: dict[str, Any] = {"tool": tool_name, "input": tool_input, "reason": reason}
        approval = self.store.add_approval(session_id, TOOL, details)
        future: asyncio.Future[ApprovalDecision] = asyncio.get_running_loop().create_future()
        self._waiting[approval.id] = future
        await self._emit(session_id, EventType.PERMISSION_REQUEST, {"approval_id": approval.id, **details})
        self._set_status(session_id, SessionStatus.WAITING_APPROVAL)
        try:
            decision = await future
        finally:
            self._waiting.pop(approval.id, None)
            if not future.done() or future.cancelled():
                # Le tour s'arrête pendant l'attente : la carte ne doit pas rester ouverte dans l'interface.
                await asyncio.shield(self._expirer(approval))
        if self.store.get_session(session_id) is not None:
            self._set_status(session_id, SessionStatus.RUNNING)
        return decision is ApprovalDecision.APPROVED

    async def decide(
        self, approval_id: int, decision: ApprovalDecision, reglages: ReglagesUpdate | None = None
    ) -> Approval:
        """Réponse de l'utilisateur à une demande d'accord (sous-session ou outil)."""
        approval = self.store.get_approval(approval_id)
        if approval is None:
            raise SessionError(404, f"demande inconnue : {approval_id}")
        if approval.kind == TOOL:
            return await self._decide_tool(approval, decision)
        decided = self.store.decide_approval(approval_id, decision)
        if decided is None:
            raise SessionError(409, "cette demande a déjà reçu une réponse")
        parent = self.get(decided.session_id)
        d = decided.details
        if reglages is not None:  # la personne a changé le modèle ou l'effort sur la carte
            d = {**d, **reglages.model_dump(include=reglages.model_fields_set)}
        payload: dict[str, Any] = {"approval_id": approval_id, "decision": decision.value}
        if decision is ApprovalDecision.APPROVED:
            sub = await self._create_sub(parent, d)
            self.store.set_approval_session(approval_id, sub.id)
            await self._emit(parent.id, EventType.LAUNCH_DECISION, {**payload, "session_id": sub.id})
        else:
            await self._emit(parent.id, EventType.LAUNCH_DECISION, payload)
            await self._deliver(
                parent.id,
                f"L'utilisateur a refusé la sous-session « {d['title']} » sur {d['machine_id']}.",
                {"kind": "denied", "approval_id": approval_id},
            )
        result = self.store.get_approval(approval_id)
        assert result is not None
        return result

    async def _decide_tool(self, approval: Approval, decision: ApprovalDecision) -> Approval:
        future = self._waiting.get(approval.id)
        if approval.decision is None and future is None:
            # Plus personne n'attend (tour arrêté, serveur relancé) : on le note, sans rien débloquer.
            await self._expirer(approval)
            raise SessionError(409, "cette demande n'attend plus : le tour de Claude s'est arrêté")
        decided = self.store.decide_approval(approval.id, decision)
        if decided is None:
            raise SessionError(409, "cette demande a déjà reçu une réponse")
        await self._emit(
            approval.session_id,
            EventType.PERMISSION_DECISION,
            {"approval_id": approval.id, "decision": decision.value},
        )
        if future is not None and not future.done():
            future.set_result(decision)
        return decided

    async def _expirer(self, approval: Approval) -> None:
        """Une demande d'accord que plus rien n'attend : notée refusée, et l'interface ferme sa carte."""
        if self.store.decide_approval(approval.id, ApprovalDecision.DENIED, by="tour arrêté") is None:
            return  # déjà décidée
        if self.store.get_session(approval.session_id) is not None:
            await self._emit(
                approval.session_id,
                EventType.PERMISSION_DECISION,
                {"approval_id": approval.id, "decision": ApprovalDecision.DENIED.value, "expired": True},
            )

    async def _create_sub(self, parent: Session, d: dict[str, Any]) -> Session:
        machine = self.store.get_machine(str(d["machine_id"]))
        runs_on = self._runs_on(machine, False) if machine is not None else None
        session = self.store.add_session(
            Session(
                id=_new_id(),
                title=str(d["title"]),
                kind=SessionKind.SUB,
                machine_id=str(d["machine_id"]),
                parent_id=parent.id,
                cwd=str(d["cwd"]),
                permission_mode=parent.permission_mode,
                status=SessionStatus.WAITING_INPUT,
                runs_on=runs_on,
                # Le modèle et l'effort choisis pour la tâche (ceux de l'orchestrateur par défaut) ; l'atelier est
                # celui de sa propre machine.
                reglages=parent.reglages.model_copy(
                    update={
                        "consignes": None,
                        "model": d.get("model", parent.reglages.model),
                        "effort": d.get("effort", parent.reglages.effort),
                    }
                ),
                created_at=now(),
            )
        )
        self._publish_session(session)
        brief = SUB_BRIEF.format(parent=parent.title, prompt=d["prompt"])
        await self._start_turn(session, brief, {"from_session": parent.id, "kind": "brief"})
        return self.get(session.id)

    async def _deliver(self, session_id: str, text: str, meta: dict[str, Any]) -> None:
        """Remet un message de claude-remote à une session : tout de suite si elle attend,
        sinon à la fin de son tour."""
        s = self.get(session_id)
        if s.status in (SessionStatus.WAITING_INPUT, SessionStatus.ERROR):
            await self._start_turn(s, text, meta)
        elif s.status is not SessionStatus.DONE:
            self._inbox.setdefault(session_id, []).append((text, meta))

    def delete(self, session_id: str) -> list[str]:
        """Supprime une session et toutes celles qui en descendent (sous-sessions, forks).
        Refusé tant que l'une d'elles travaille ou attend un accord : son tour écrirait dans le vide."""
        self.get(session_id)
        sessions = self.store.list_sessions()
        ids, i = [session_id], 0
        while i < len(ids):
            ids += [s.id for s in sessions if s.parent_id == ids[i]]
            i += 1
        occupees = [
            s for s in sessions if s.id in ids and s.status in (SessionStatus.RUNNING, SessionStatus.WAITING_APPROVAL)
        ]
        if occupees:
            raise SessionError(
                409, f"« {occupees[0].title} » est en cours : attends la fin de son tour avant de supprimer"
            )
        self.store.delete_sessions(ids)
        for sid in ids:
            self._inbox.pop(sid, None)
        self.bus.publish({"type": "sessions_deleted", "ids": ids})
        return ids

    async def clore(self, session_id: str, compte_rendu: str, enfants: str = "clore") -> Session:
        """Clôt une session à la main : son compte rendu entre dans son fil, ses propositions de sous-session en
        attente sont refusées, et ses sous-sessions ouvertes sont closes aussi ou rattachées à sa parente.
        Refusé tant qu'elle (ou une sous-session à clore) travaille ou attend un accord."""
        session = self.get(session_id)
        sessions = self.store.list_sessions()
        a_clore, i = [session], 0
        while enfants == "clore" and i < len(a_clore):
            a_clore += [s for s in sessions if s.parent_id == a_clore[i].id and s.status is not SessionStatus.DONE]
            i += 1
        occupees = [s for s in a_clore if s.status in (SessionStatus.RUNNING, SessionStatus.WAITING_APPROVAL)]
        if occupees:
            raise SessionError(409, f"« {occupees[0].title} » est en cours : attends la fin de son tour avant de clore")
        if enfants == "rattacher":
            for s in sessions:
                if s.parent_id == session.id and s.status is not SessionStatus.DONE:
                    self._publish_session(self.store.update_session(s.id, parent_id=session.parent_id))
        ids = {s.id for s in a_clore}
        for approval in self.store.list_approvals(pending_only=True):
            # Seules des propositions de sous-session peuvent attendre ici (un outil en attente garde son tour).
            if approval.session_id in ids and self.store.decide_approval(approval.id, ApprovalDecision.DENIED):
                payload = {"approval_id": approval.id, "decision": ApprovalDecision.DENIED.value}
                await self._emit(approval.session_id, EventType.LAUNCH_DECISION, payload)
        for s in reversed(a_clore):
            texte = compte_rendu if s.id == session.id else f"Close avec « {session.title} »."
            await self._emit(s.id, EventType.CLOTURE, {"compte_rendu": texte, "par": session.id})
            self._set_status(s.id, SessionStatus.DONE)
            self._inbox.pop(s.id, None)
        return self.get(session.id)

    async def drain(self) -> None:
        """Attend la fin de tous les tours en cours (tests, arrêt propre)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)
            # Une tâche finie ne quitte l'ensemble qu'à son rappel : sans ce passage de main, attendre une tâche
            # déjà finie ne rend jamais la main et la boucle tourne sans fin.
            await asyncio.sleep(0)

    # --- interne --------------------------------------------------------------------
    def _ouverte(self, kind: SessionKind) -> Session | None:
        """La session principale (ou Claude Remote) encore ouverte, s'il y en a une."""
        for s in self.store.list_sessions():
            if s.kind is kind and (s.status in ACTIVE_STATUSES or s.status is SessionStatus.PAUSED):
                return s
        return None

    async def _start_turn(self, session: Session, prompt: str, meta: dict[str, Any] | None = None) -> None:
        machine = self.store.get_machine(session.runs_on or session.machine_id)
        if machine is None:
            raise SessionError(409, f"machine introuvable : {session.runs_on or session.machine_id}")
        runner = self.runner_for(machine)
        resume: str | None
        if session.sdk_session_id:
            resume, fork = session.sdk_session_id, False
        elif session.kind is SessionKind.FORK:
            parent = self.get(session.parent_id or "")
            resume, fork = parent.sdk_session_id, True  # premier tour d'un fork : copie de l'historique
        else:
            resume, fork = None, False

        await self._emit(session.id, EventType.USER_MESSAGE, {"text": prompt, **(meta or {})})
        session = self._set_status(session.id, SessionStatus.RUNNING)
        if session.runs_on and resume is None:  # premier tour : Claude apprend quelle machine il mène
            prompt = _consigne_noeud(self.store.get_machine(session.machine_id), machine) + prompt
        req = TurnRequest(session=session, prompt=prompt, resume=resume, fork=fork, orchestrator=self)
        task = asyncio.create_task(self._run_turn(runner, req))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _run_turn(self, runner: Runner, req: TurnRequest) -> None:
        sid = req.session.id

        async def emit(type_: EventType, payload: dict[str, Any]) -> None:
            await self._emit(sid, type_, payload)

        try:
            sdk_id = await runner.run_turn(req, emit)
        except Exception as exc:  # tout échec de l'exécuteur doit se voir dans l'interface
            message = str(exc) or exc.__class__.__name__
            await self._emit(sid, EventType.ERROR, {"message": message})
            self._set_status(sid, SessionStatus.ERROR)
            s = self.get(sid)
            if s.kind is SessionKind.SUB and s.parent_id and not self.store.has_event(sid, EventType.RESULT):
                await self._deliver(
                    s.parent_id,
                    f"La sous-session « {s.title} » ({s.machine_id}) a échoué : {message}",
                    {"from_session": sid, "kind": "failed"},
                )
            await self._flush_inbox(sid)
            return
        self.store.update_session(sid, sdk_session_id=sdk_id)
        # Une sous-session qui a renvoyé son résultat a fini son travail.
        finished = req.session.kind is SessionKind.SUB and self.store.has_event(sid, EventType.RESULT)
        self._set_status(sid, SessionStatus.DONE if finished else SessionStatus.WAITING_INPUT)
        await self._flush_inbox(sid)

    async def _flush_inbox(self, session_id: str) -> None:
        pending = self._inbox.pop(session_id, [])
        if not pending:
            return
        text = "\n\n".join(t for t, _ in pending)
        meta = pending[0][1] if len(pending) == 1 else {"kind": "batch"}
        await self._deliver(session_id, text, meta)

    async def _emit(self, session_id: str, type_: EventType, payload: dict[str, Any]) -> None:
        event = self.store.add_event(session_id, type_, payload)
        self.bus.publish({"type": "event", "event": event.model_dump(mode="json")})

    def _set_status(self, session_id: str, status: SessionStatus) -> Session:
        session = self.store.update_session(session_id, status=status)
        self._publish_session(session)
        return session

    def _publish_session(self, session: Session) -> None:
        self.bus.publish({"type": "session", "session": session.model_dump(mode="json")})


def _decrire(m: Machine) -> str:
    if m.role is MachineRole.CONTACT:
        return f"{m.id} (nœud de contact)"
    if m.kind is MachineKind.NOEUD:
        return f"{m.id} (nœud" + (f" du serveur {m.parent_id})" if m.parent_id else ")")
    return f"{m.id} (serveur)" if m.kind is MachineKind.SERVEUR else f"{m.id} ({m.role.value})"


def _reglages_sures(model: str | None, effort: str | None) -> ReglagesUpdate:
    """Ce que Claude a proposé, s'il est valide ; un champ invalide ou vide est ignoré (on garde le défaut)."""
    champs: dict[str, str] = {}
    for nom, v in (("model", model), ("effort", effort)):
        if v:
            try:
                ReglagesUpdate(**{nom: v})
            except ValueError:
                continue
            champs[nom] = v
    return ReglagesUpdate(**champs)


def _new_id() -> str:
    return uuid.uuid4().hex[:12]


def _title_from(prompt: str) -> str:
    first = prompt.strip().splitlines()[0] if prompt.strip() else "Session"
    return first if len(first) <= 60 else first[:59].rstrip() + "…"


def _consigne_noeud(noeud: Machine | None, serveur: Machine) -> str:
    """Ce que Claude doit savoir quand il tourne sur le serveur pour agir sur un de ses nœuds."""
    if noeud is None:
        return ""
    cible = ssh_destination(noeud.ssh_target or noeud.id)
    return (
        f"[claude-remote] Cette session vise le nœud {noeud.name}, joignable par `ssh {cible}`. "
        f"Tu tournes sur son serveur {serveur.name} : lance chaque commande destinée au nœud par ssh, "
        "et ne modifie pas le serveur lui-même sans qu'on te le demande.\n\n"
    )
