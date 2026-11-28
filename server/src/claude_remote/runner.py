"""Exécuteurs : ce qui fait réellement tourner un tour de conversation Claude.

Le gestionnaire de sessions ne parle qu'à l'interface `Runner`. Deux implémentations :

- `FakeRunner` (ici) : un faux Claude qui rejoue des scénarios écrits à l'avance.
  Il sert aux tests et à la démo : rien n'est envoyé à Anthropic, l'abonnement
  n'est pas consommé, le résultat est toujours le même.
- l'exécuteur réel (jalon 2) : pilote Claude Code avec le Claude Agent SDK.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from .models import EventType, Session, SessionKind

Emit = Callable[[EventType, dict[str, Any]], Awaitable[None]]


class Orchestrator(Protocol):
    """Ce que les outils de claude-remote permettent à Claude (jalon 4).

    La session principale peut proposer une sous-session et voir l'état des sessions ;
    une sous-session peut renvoyer son résultat. Chaque méthode renvoie le texte que
    Claude reçoit comme résultat de l'outil."""

    async def propose_subsession(self, parent_id: str, machine_id: str, cwd: str, prompt: str, title: str) -> str: ...

    async def list_sessions(self) -> str: ...

    async def return_result(self, session_id: str, summary: str) -> str: ...


# Nom des outils, tels que Claude les voit : mcp__claude-remote__<nom>.
TOOL_SERVER = "claude-remote"
START_SUBSESSION = "start_subsession"
LIST_SESSIONS = "list_sessions"
RETURN_RESULT = "return_result"


def tools_for(kind: SessionKind) -> tuple[str, ...]:
    if kind is SessionKind.PRINCIPAL:
        return (START_SUBSESSION, LIST_SESSIONS)
    if kind is SessionKind.SUB:
        return (RETURN_RESULT,)
    return ()


async def call_tool(orch: Orchestrator, session: Session, name: str, args: dict[str, Any]) -> str:
    """Exécute un outil de claude-remote pour `session` ; refuse ceux que son type n'a pas."""
    if name not in tools_for(session.kind):
        return f"outil {name} indisponible pour une session de type {session.kind.value}"
    if name == START_SUBSESSION:
        return await orch.propose_subsession(
            session.id,
            str(args.get("machine_id", "")),
            str(args.get("cwd") or session.cwd),
            str(args.get("prompt", "")),
            str(args.get("title", "")),
        )
    if name == LIST_SESSIONS:
        return await orch.list_sessions()
    return await orch.return_result(session.id, str(args.get("summary", "")))


@dataclass(frozen=True)
class TurnRequest:
    session: Session
    prompt: str
    resume: str | None  # identifiant de session SDK à reprendre (None = nouvelle session)
    fork: bool  # True = reprendre `resume` dans une NOUVELLE session (historique copié)
    orchestrator: Orchestrator | None = None  # outils de claude-remote (None = aucun)


class Runner(Protocol):
    async def run_turn(self, req: TurnRequest, emit: Emit) -> str:
        """Joue un tour complet et renvoie l'identifiant de session SDK obtenu."""
        ...


class RunnerError(Exception):
    """Échec d'un tour (Claude Code injoignable, session SDK perdue…)."""


@dataclass(frozen=True)
class Step:
    """Une étape de scénario : un message de Claude, un appel d'outil ou une erreur."""

    kind: str  # "assistant" | "tool" | "call" | "error"
    text: str = ""
    data: dict[str, Any] = field(default_factory=dict)


def say(text: str) -> Step:
    return Step("assistant", text)


def tool(name: str, command: str, output: str = "") -> Step:
    return Step("tool", data={"name": name, "input": {"command": command}, "output": output})


def read(path: str, output: str) -> Step:
    return Step("tool", data={"name": "Read", "input": {"file_path": path}, "output": output})


def use(name: str, **args: Any) -> Step:
    """Appel d'un outil de claude-remote (lancer une sous-session, renvoyer le résultat…)."""
    return Step("call", data={"name": name, "args": args})


def fail(message: str) -> Step:
    return Step("error", message)


@dataclass
class FakeRunner:
    """Faux Claude. Chaque règle associe un mot-clé du message à une suite d'étapes ;
    sans règle correspondante, il répond « Reçu : <message> »."""

    rules: list[tuple[str, list[Step]]] = field(default_factory=list)
    delay: float = 0.0  # pause entre les étapes, pour voir l'interface bouger en démo
    fallback: Callable[[str], list[Step]] | None = None  # réponse sans règle ; défaut « Reçu : … »
    calls: list[TurnRequest] = field(default_factory=list)

    def when(self, keyword: str, *steps: Step) -> FakeRunner:
        self.rules.append((keyword.lower(), list(steps)))
        return self

    async def run_turn(self, req: TurnRequest, emit: Emit) -> str:
        self.calls.append(req)
        sdk_id = req.resume if (req.resume and not req.fork) else f"fake-{uuid.uuid4().hex[:12]}"
        for step in self._script(req.prompt):
            if self.delay:
                await asyncio.sleep(self.delay)
            if step.kind == "assistant":
                await emit(EventType.ASSISTANT_MESSAGE, {"text": step.text})
            elif step.kind == "tool":
                tool_id = f"fake-tool-{uuid.uuid4().hex[:8]}"
                await emit(EventType.TOOL, {"id": tool_id, "name": step.data["name"], "input": step.data["input"]})
                if step.data.get("output"):
                    if self.delay:
                        await asyncio.sleep(self.delay)
                    result = {"tool_use_id": tool_id, "output": step.data["output"], "is_error": False}
                    await emit(EventType.TOOL_RESULT, result)
            elif step.kind == "call":
                tool_id = f"fake-tool-{uuid.uuid4().hex[:8]}"
                name, args = step.data["name"], step.data["args"]
                await emit(EventType.TOOL, {"id": tool_id, "name": f"mcp__{TOOL_SERVER}__{name}", "input": args})
                out = await call_tool(req.orchestrator, req.session, name, args) if req.orchestrator else "pas d'outils"
                await emit(EventType.TOOL_RESULT, {"tool_use_id": tool_id, "output": out, "is_error": False})
            elif step.kind == "error":
                raise RunnerError(step.text)
        return sdk_id

    def _script(self, prompt: str) -> list[Step]:
        low = prompt.lower()
        for keyword, steps in self.rules:
            if keyword in low:
                return steps
        if self.fallback is not None:
            return self.fallback(prompt)
        return [say(f"Reçu : {prompt}")]


def demo_runner(delay: float = 0.4) -> FakeRunner:
    """Faux Claude de la démo (`serve --fake`) et des tests de bout en bout : il lit un
    fichier, puis répond. Rien n'est envoyé à Anthropic."""
    runner = FakeRunner(
        delay=delay,
        fallback=lambda prompt: [
            say("Je regarde le dossier de travail."),
            read("README.md", "# Exemple\nCe fichier est un exemple du faux Claude."),
            say(f"Reçu : {prompt}"),
        ],
    )
    # Ordre des règles : la première qui correspond gagne.
    runner.when(
        "résultat de la sous-session",
        say("Bien reçu. La sous-session a terminé, voici son résultat ci-dessus."),
    )
    runner.when("a refusé la sous-session", say("Compris, je ne lance rien."))
    runner.when("a échoué", say("La sous-session a échoué : je regarde l'erreur avec toi."))
    runner.when(
        "consigne de l'orchestrateur",
        say("Je m'en occupe."),
        read("/etc/os-release", 'NAME="Debian GNU/Linux"\nVERSION="12"'),
        use(RETURN_RESULT, summary="Machine prête : Debian GNU/Linux 12, rien de bloquant."),
        say("Résultat renvoyé à la session principale."),
    )
    runner.when(
        "sous-session",
        say("Je propose une sous-session sur worker-1 pour ça."),
        use(
            START_SUBSESSION, machine_id="worker-1", cwd="/opt", title="Préparer worker-1", prompt="Vérifie le système."
        ),
        say("Proposition envoyée : lance-la si tu es d'accord."),
    )
    runner.when(
        "erreur",
        say("Je tente quelque chose qui va échouer."),
        fail("faux Claude : erreur demandée par le message"),
    )
    runner.when(
        "raid",
        say("Je regarde l'état du RAID."),
        tool("Bash", "cat /proc/mdstat", "md0 : active raid1 sdb1[1] sda1[0]\n      976630464 blocks [2/2] [UU]"),
        say("md0 est sain : deux disques sur deux, [UU]."),
    )
    return runner
