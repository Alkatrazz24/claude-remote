"""L'exécuteur réel, branché sur un faux SDK : on vérifie ce qu'il envoie à Claude Code
et comment il traduit les messages reçus, sans jamais lancer Claude Code."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import pytest
from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    PermissionResultAllow,
    PermissionResultDeny,
    ResultMessage,
    SystemMessage,
    TextBlock,
    ToolPermissionContext,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
)

from claude_remote.claude_runner import ClaudeRunner, api_key_in_env
from claude_remote.cli import main
from claude_remote.models import EventType, Session, SessionKind, SessionStatus
from claude_remote.runner import RunnerError, TurnRequest
from claude_remote.store import now


def session(mode: str = "default") -> Session:
    return Session(
        id="s1",
        title="t",
        kind=SessionKind.PRINCIPAL,
        machine_id="main",
        parent_id=None,
        cwd="/root",
        permission_mode=mode,
        status=SessionStatus.RUNNING,
        created_at=now(),
    )


def result(sid: str = "sdk-1", error: bool = False) -> ResultMessage:
    return ResultMessage(
        subtype="error_during_execution" if error else "success",
        duration_ms=1,
        duration_api_ms=1,
        is_error=error,
        num_turns=1,
        session_id=sid,
        errors=["plus de quota"] if error else None,
    )


class FakeSDK:
    """Remplace `claude_agent_sdk.query` : enregistre les options et rejoue des messages.
    Un tuple ("ask", outil, entrée) passe d'abord par le hook PreToolUse, puis par can_use_tool
    si le hook ne refuse pas, comme le ferait Claude Code. Un tuple ("hook", outil, entrée)
    n'appelle que le hook : c'est le cas d'un Bash que Claude Code accepterait seul."""

    def __init__(self, *script: Any) -> None:
        self.script = script
        self.options: ClaudeAgentOptions | None = None
        self.prompt: str | None = None
        self.decisions: list[str] = []

    async def __call__(self, *, prompt: str, options: ClaudeAgentOptions) -> AsyncIterator[Any]:
        self.prompt, self.options = prompt, options
        for item in self.script:
            if isinstance(item, tuple):
                kind, name, tool_input = item
                hook = options.hooks["PreToolUse"][0].hooks[0]  # type: ignore[index]
                out = await hook({"tool_name": name, "tool_input": tool_input}, "t1", {"signal": None})
                if out.get("hookSpecificOutput", {}).get("permissionDecision") == "deny":
                    self.decisions.append("hook-deny")
                elif kind == "hook":
                    self.decisions.append("auto-allow")  # Claude Code l'accepterait sans demander
                else:
                    assert options.can_use_tool is not None
                    d = await options.can_use_tool(name, tool_input, ToolPermissionContext(tool_use_id="t1"))
                    self.decisions.append(d.behavior)
            else:
                yield item


class Recorder:
    def __init__(self) -> None:
        self.events: list[tuple[EventType, dict[str, Any]]] = []

    async def __call__(self, type_: EventType, payload: dict[str, Any]) -> None:
        self.events.append((type_, payload))


@pytest.fixture(autouse=True)
def no_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"):
        monkeypatch.delenv(var, raising=False)


async def test_translates_messages_into_events() -> None:
    sdk = FakeSDK(
        SystemMessage(subtype="init", data={"session_id": "sdk-1"}),
        AssistantMessage(
            content=[TextBlock("Je regarde."), ToolUseBlock("t1", "Read", {"file_path": "/etc/hosts"})], model="m"
        ),
        UserMessage(content=[ToolResultBlock("t1", "127.0.0.1 localhost")]),
        AssistantMessage(content=[TextBlock("interne")], model="m", parent_tool_use_id="t9"),
        AssistantMessage(content=[TextBlock("Fini.")], model="m"),
        result("sdk-1"),
    )
    rec = Recorder()
    sdk_id = await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "état ?", None, False), rec)
    assert sdk_id == "sdk-1" and sdk.prompt == "état ?"
    assert [t for t, _ in rec.events] == [
        EventType.ASSISTANT_MESSAGE,
        EventType.TOOL,
        EventType.TOOL_RESULT,
        EventType.ASSISTANT_MESSAGE,
    ]
    assert rec.events[2][1] == {"tool_use_id": "t1", "output": "127.0.0.1 localhost", "is_error": False}
    assert rec.events[-1][1]["text"] == "Fini."  # le texte du sous-agent n'apparaît pas


async def test_options_resume_fork_and_isolation() -> None:
    sdk = FakeSDK(result("sdk-2"))
    req = TurnRequest(session("acceptEdits").model_copy(update={"cwd": "/opt/app"}), "x", "sdk-1", True)
    assert await ClaudeRunner(query_fn=sdk).run_turn(req, Recorder()) == "sdk-2"
    o = sdk.options
    assert o is not None
    assert (o.resume, o.fork_session, str(o.cwd)) == ("sdk-1", True, "/opt/app")
    assert o.setting_sources == []  # aucune règle « allow » ni hook du disque
    assert o.permission_mode == "default"  # acceptEdits contournerait le contrôle avant le jalon 5
    assert o.can_use_tool is not None
    assert o.hooks is not None
    (matcher,) = o.hooks["PreToolUse"]
    assert matcher.matcher is None and matcher.on_failure == "block"  # tous les outils, échec = blocage


async def test_only_read_only_tools_are_allowed() -> None:
    sdk = FakeSDK(
        ("ask", "Read", {"file_path": "/etc/hosts"}),
        ("hook", "Bash", {"command": "ls"}),  # Bash « sans risque » : seul le hook le voit
        ("ask", "Bash", {"command": "mkfs.ext4 /dev/sdb"}),
        ("ask", "Write", {"file_path": "/root/x", "content": "y"}),
        result(),
    )
    rec = Recorder()
    await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False), rec)
    assert sdk.decisions == ["allow", "hook-deny", "hook-deny", "hook-deny"]
    denied = [p for t, p in rec.events if t is EventType.TOOL and p.get("denied")]
    assert [p["name"] for p in denied] == ["Bash", "Bash", "Write"]
    assert "jalon 5" in denied[0]["reason"]


async def test_can_use_tool_is_a_second_barrier() -> None:
    sdk = FakeSDK(result())
    await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False), Recorder())
    assert sdk.options is not None and sdk.options.can_use_tool is not None
    ctx = ToolPermissionContext(tool_use_id="t1")
    assert isinstance(await sdk.options.can_use_tool("Edit", {}, ctx), PermissionResultDeny)
    assert isinstance(await sdk.options.can_use_tool("Grep", {}, ctx), PermissionResultAllow)


async def test_error_result_raises() -> None:
    sdk = FakeSDK(result(error=True))
    with pytest.raises(RunnerError, match="plus de quota"):
        await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False), Recorder())


async def test_no_session_means_not_logged_in() -> None:
    with pytest.raises(RunnerError, match="connecté"):
        await ClaudeRunner(query_fn=FakeSDK()).run_turn(TurnRequest(session(), "x", None, False), Recorder())


async def test_refuses_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    sdk = FakeSDK(result())
    with pytest.raises(RunnerError, match="abonnement"):
        await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False), Recorder())
    assert sdk.options is None  # Claude Code n'a même pas été lancé
    assert api_key_in_env() == "ANTHROPIC_API_KEY"
    assert main(["serve", "--db", ":memory:"]) == 2


class FakeOrchestrator:
    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []

    async def propose_subsession(self, *args: Any) -> str:
        self.calls.append(("propose", args))
        return "proposé"

    async def list_sessions(self) -> str:
        return "aucune"

    async def return_result(self, *args: Any) -> str:
        self.calls.append(("result", args))
        return "transmis"


@pytest.mark.parametrize(
    ("kind", "tools"),
    [
        (SessionKind.PRINCIPAL, {"start_subsession", "list_sessions"}),
        (SessionKind.SUB, {"return_result"}),
        (SessionKind.INDEPENDENT, set()),
        (SessionKind.FORK, set()),
    ],
)
async def test_claude_remote_tools_by_kind(kind: SessionKind, tools: set[str]) -> None:
    orch = FakeOrchestrator()
    sdk = FakeSDK(
        ("ask", "mcp__claude-remote__start_subsession", {"machine_id": "worker-1", "prompt": "x"}),
        ("ask", "mcp__claude-remote__return_result", {"summary": "x"}),
        result(),
    )
    req = TurnRequest(session().model_copy(update={"kind": kind}), "x", None, False, orchestrator=orch)
    await ClaudeRunner(query_fn=sdk).run_turn(req, Recorder())
    o = sdk.options
    assert o is not None
    servers = o.mcp_servers if isinstance(o.mcp_servers, dict) else {}
    if tools:
        server = servers["claude-remote"]
        assert server["type"] == "sdk"
    else:
        assert servers == {}
    allowed = {"mcp__claude-remote__" + t for t in tools}
    expected = [
        "allow" if "mcp__claude-remote__start_subsession" in allowed else "hook-deny",
        "allow" if "mcp__claude-remote__return_result" in allowed else "hook-deny",
    ]
    assert sdk.decisions == expected
    prompt = o.system_prompt
    if kind in (SessionKind.PRINCIPAL, SessionKind.SUB):
        assert isinstance(prompt, dict) and "claude-remote" in prompt["append"]
    else:
        assert prompt is None


async def test_tool_handlers_call_the_orchestrator() -> None:
    orch = FakeOrchestrator()
    runner = ClaudeRunner(query_fn=FakeSDK(result()))
    principal = TurnRequest(session().model_copy(update={"kind": SessionKind.PRINCIPAL}), "x", None, False, orch)
    tools = {t.name: t for t in runner.sdk_tools(principal)}
    out = await tools["start_subsession"].handler({"machine_id": "worker-1", "prompt": "p", "title": "t"})
    assert out == {"content": [{"type": "text", "text": "proposé"}]}
    assert orch.calls == [("propose", ("s1", "worker-1", "/root", "p", "t"))]
    assert (await tools["list_sessions"].handler({}))["content"][0]["text"] == "aucune"

    sub = TurnRequest(session().model_copy(update={"kind": SessionKind.SUB}), "x", None, False, orch)
    (only,) = runner.sdk_tools(sub)
    await only.handler({"summary": "fini"})
    assert orch.calls[-1] == ("result", ("s1", "fini"))
