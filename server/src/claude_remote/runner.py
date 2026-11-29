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

from .guard import classify
from .models import EventType, Session, SessionKind

Emit = Callable[[EventType, dict[str, Any]], Awaitable[None]]


class Orchestrator(Protocol):
    """Ce que claude-remote offre à un tour de Claude.

    Jalon 4 : la session principale peut proposer une sous-session et voir l'état des sessions ;
    une sous-session peut renvoyer son résultat. Ces méthodes renvoient le texte que Claude
    reçoit comme résultat de l'outil. Jalon 5 : demander l'accord de l'utilisateur avant un outil."""

    async def propose_subsession(
        self,
        parent_id: str,
        machine_id: str,
        cwd: str,
        prompt: str,
        title: str,
        model: str | None = None,
        effort: str | None = None,
    ) -> str: ...

    async def list_sessions(self) -> str: ...

    async def return_result(self, session_id: str, summary: str) -> str: ...

    async def request_permission(
        self, session_id: str, tool_name: str, tool_input: dict[str, Any], reason: str
    ) -> bool:
        """Attend la réponse de l'utilisateur : True s'il autorise l'outil."""
        ...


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
            str(args.get("model") or "") or None,
            str(args.get("effort") or "") or None,
        )
    if name == LIST_SESSIONS:
        return await orch.list_sessions()
    return await orch.return_result(session.id, str(args.get("summary", "")))


def own_tool_names(kind: SessionKind) -> frozenset[str]:
    """Les outils de claude-remote de ce type de session, sous le nom que Claude voit."""
    return frozenset(f"mcp__{TOOL_SERVER}__{n}" for n in tools_for(kind))


async def gate(req: TurnRequest, tool_name: str, tool_input: dict[str, Any], emit: Emit) -> str | None:
    """Le garde-fou appliqué à un appel d'outil. Renvoie None si l'outil passe, sinon le message
    de refus que Claude recevra. « À demander » attend la réponse de l'utilisateur."""
    session = req.session
    if req.orchestrator is not None and tool_name in own_tool_names(session.kind):
        return None
    verdict = classify(tool_name, tool_input, session.permission_mode, session.cwd)
    if verdict.decision == "allow":
        return None
    if verdict.decision == "deny":
        reason = (
            f"claude-remote a bloqué {tool_name} : {verdict.reason}. Ce n'est jamais fait via Claude ; "
            "si c'est vraiment voulu, l'utilisateur le fera lui-même dans un terminal."
        )
        await emit(EventType.TOOL, {"name": tool_name, "input": tool_input, "denied": True, "reason": reason})
        return reason
    if req.orchestrator is None:
        return f"{tool_name} refusé : {verdict.reason}, et aucune demande d'accord n'est possible ici."
    if await req.orchestrator.request_permission(session.id, tool_name, tool_input, verdict.reason):
        return None
    return f"L'utilisateur a refusé {tool_name} ({verdict.reason}). Ne réessaie pas sans lui demander."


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

    kind: str  # "assistant" | "tool" | "call" | "compaction" | "error"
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


def compacte() -> Step:
    """Claude Code résume l'historique pour libérer la fenêtre de contexte."""
    return Step("compaction")


FENETRE_DEMO = 200_000  # taille de fenêtre affichée par le faux Claude


@dataclass
class FakeRunner:
    """Faux Claude. Chaque règle associe un mot-clé du message à une suite d'étapes ;
    sans règle correspondante, il répond « Reçu : <message> »."""

    rules: list[tuple[str, list[Step]]] = field(default_factory=list)
    delay: float = 0.0  # pause entre les étapes, pour voir l'interface bouger en démo
    fallback: Callable[[str], list[Step]] | None = None  # réponse sans règle ; défaut « Reçu : … »
    calls: list[TurnRequest] = field(default_factory=list)
    contexte: bool = False  # True : chaque tour rend compte du contexte, comme le vrai Claude Code
    _occupe: dict[str, int] = field(default_factory=dict)  # fenêtre occupée par session SDK

    def when(self, keyword: str, *steps: Step) -> FakeRunner:
        self.rules.append((keyword.lower(), list(steps)))
        return self

    async def run_turn(self, req: TurnRequest, emit: Emit) -> str:
        self.calls.append(req)
        sdk_id = req.resume if (req.resume and not req.fork) else f"fake-{uuid.uuid4().hex[:12]}"
        occupe = self._occupe.get(req.resume or "", 18_000)  # un fork part du contexte de son parent
        for step in self._script(req.prompt):
            if self.delay:
                await asyncio.sleep(self.delay)
            if step.kind == "assistant":
                await emit(EventType.ASSISTANT_MESSAGE, {"text": step.text})
            elif step.kind == "tool":
                tool_id = f"fake-tool-{uuid.uuid4().hex[:8]}"
                name, tool_input = step.data["name"], step.data["input"]
                # Comme Claude Code : le garde-fou (hook PreToolUse) passe avant que l'appel ne parvienne.
                refused = await gate(req, name, tool_input, emit)
                await emit(EventType.TOOL, {"id": tool_id, "name": name, "input": tool_input})
                if refused is not None:
                    await emit(EventType.TOOL_RESULT, {"tool_use_id": tool_id, "output": refused, "is_error": True})
                elif step.data.get("output"):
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
            elif step.kind == "compaction":
                await emit(EventType.COMPACTION, {"declencheur": "auto", "avant": occupe})
                occupe = 6_000  # le résumé remplace l'historique
            elif step.kind == "error":
                raise RunnerError(step.text)
            occupe += 1_500 + 4 * len(step.text) + 4 * len(str(step.data.get("output", "")))
        self._occupe[sdk_id] = occupe
        if self.contexte:
            entree = 2 * occupe
            await emit(
                EventType.CONTEXTE,
                {
                    "modele": req.session.reglages.model or "claude-opus-5-5",
                    "occupe": occupe,
                    "fenetre": FENETRE_DEMO,
                    "entree": entree // 10,
                    "sortie": 600 + 2 * len(req.prompt),
                    "cache_lu": entree - entree // 10,
                    "cache_cree": 1_200,
                    "cout_usd": None,
                },
            )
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
        contexte=True,
        fallback=lambda prompt: [
            say("Je regarde le dossier de travail."),
            read("README.md", "# Exemple\nCe fichier est un exemple du faux Claude."),
            say(f"Reçu : {prompt}"),
        ],
    )
    # Ordre des règles : la première qui correspond gagne.
    runner.when(
        "relecture ponytail",
        say(
            "Ce que ça fait : la session a vérifié le RAID et lu le dossier de travail.\n"
            "- [important] le contrôle du RAID ne regarde que md0 : un second ensemble en panne passerait inaperçu\n"
            "- [détail] la commande lit /proc/mdstat deux fois"
        ),
    )
    runner.when(
        "résultat de la sous-session",
        say("Bien reçu. La sous-session a terminé, voici son résultat ci-dessus."),
    )
    runner.when(
        "compacte",
        say("L'historique devient long : Claude Code le résume."),
        compacte(),
        say("Contexte compacté, je continue avec le résumé."),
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
            START_SUBSESSION,
            machine_id="worker-1",
            cwd="/opt",
            title="Préparer worker-1",
            prompt="Vérifie le système.",
            model="claude-haiku-5-5",  # une simple vérification : le modèle le plus léger suffit
            effort="low",
        ),
        say("Proposition envoyée : lance-la si tu es d'accord."),
    )
    runner.when(
        "installe",
        say("Il faut installer le paquet : je te demande l'accord."),
        tool("Bash", "dnf install -y htop", "Installé : htop-3.3.0"),
        say("C'est fait."),
    )
    runner.when(
        "formate",
        say("Je tente de formater le disque."),
        tool("Bash", "mkfs.ext4 /dev/sdb1", "ne doit jamais s'afficher"),
        say("Bloqué par claude-remote : c'est à toi de le faire dans un terminal si c'est voulu."),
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
