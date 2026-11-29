"""L'exécuteur réel, branché sur un faux SDK : on vérifie ce qu'il envoie à Claude Code
et comment il traduit les messages reçus, sans jamais lancer Claude Code."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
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
    si le hook n'a pas tranché, comme le ferait Claude Code. Le hook de claude-remote tranche
    toujours : « allow » ou « hook-deny ». Un tuple ("can", outil, entrée) n'appelle que
    can_use_tool, comme si Claude Code demandait encore après le hook."""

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
                assert options.can_use_tool is not None
                if kind == "can":
                    d = await options.can_use_tool(name, tool_input, ToolPermissionContext(tool_use_id="t1"))
                    self.decisions.append(d.behavior)
                    continue
                hook = options.hooks["PreToolUse"][0].hooks[0]  # type: ignore[index]
                out = await hook({"tool_name": name, "tool_input": tool_input}, "t1", {"signal": None})
                decision = out.get("hookSpecificOutput", {}).get("permissionDecision")
                if decision == "deny":
                    self.decisions.append("hook-deny")
                elif decision == "allow":
                    self.decisions.append("allow")
                else:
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
    assert o.permission_mode == "default"  # acceptEdits est appliqué par le garde-fou, pas par Claude Code
    assert o.can_use_tool is not None
    assert o.hooks is not None
    (matcher,) = o.hooks["PreToolUse"]
    assert matcher.matcher is None and matcher.on_failure == "block"  # tous les outils, échec = blocage
    assert matcher.timeout is not None and matcher.timeout >= 3600  # une demande d'accord peut attendre


async def test_the_guard_decides_every_tool() -> None:
    orch = FakeOrchestrator(answers=[True, False])
    sdk = FakeSDK(
        ("ask", "Read", {"file_path": "/etc/hosts"}),
        ("ask", "Bash", {"command": "ls"}),  # lecture seule : passe sans demander
        ("ask", "Bash", {"command": "mkfs.ext4 /dev/sdb"}),  # irréversible : refusé sans demander
        ("ask", "Bash", {"command": "dnf install -y htop"}),  # demandé, autorisé
        ("ask", "Write", {"file_path": "/root/x", "content": "y"}),  # demandé, refusé
        ("ask", "Read", {"file_path": "/root/.claude/.credentials.json"}),  # identifiants : jamais
        result(),
    )
    rec = Recorder()
    await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False, orch), rec)
    assert sdk.decisions == ["allow", "allow", "hook-deny", "allow", "hook-deny", "hook-deny"]
    assert [c for c in orch.calls if c[0] == "permission"] == [
        ("permission", ("s1", "Bash", {"command": "dnf install -y htop"}, "installation ou mise à jour de paquets")),
        ("permission", ("s1", "Write", {"file_path": "/root/x", "content": "y"}, "écriture du fichier /root/x")),
    ]
    denied = [p for t, p in rec.events if t is EventType.TOOL and p.get("denied")]
    assert [p["name"] for p in denied] == ["Bash", "Read"]  # seuls les refus du garde-fou s'affichent ainsi
    assert "terminal" in denied[0]["reason"]


async def test_without_orchestrator_nothing_can_be_asked() -> None:
    sdk = FakeSDK(("ask", "Bash", {"command": "systemctl restart nginx"}), result())
    await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False), Recorder())
    assert sdk.decisions == ["hook-deny"]


async def test_can_use_tool_is_a_second_barrier() -> None:
    orch = FakeOrchestrator(answers=[True])
    sdk = FakeSDK(
        ("ask", "Bash", {"command": "systemctl restart nginx"}),  # autorisé par l'utilisateur dans le hook
        ("can", "Bash", {"command": "systemctl restart nginx"}),
        ("can", "Edit", {"file_path": "/root/y"}),  # jamais passé par le hook
        ("can", "Grep", {"pattern": "x"}),
        result(),
    )
    await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False, orch), Recorder())
    assert sdk.decisions == ["allow", "allow", "deny", "allow"]


async def test_error_result_raises() -> None:
    sdk = FakeSDK(result(error=True))
    with pytest.raises(RunnerError, match="plus de quota"):
        await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "x", None, False), Recorder())


async def test_connexion_expiree_dit_quoi_faire() -> None:
    expiree = result(error=True)
    expiree.errors = ["Failed to authenticate: OAuth session expired and could not be refreshed"]
    with pytest.raises(RunnerError, match=r"pas connecté.*« /login ».*OAuth session expired"):
        await ClaudeRunner(query_fn=FakeSDK(expiree)).run_turn(TurnRequest(session(), "x", None, False), Recorder())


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
    def __init__(self, answers: list[bool] | None = None) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.answers = list(answers or [])

    async def request_permission(self, *args: Any) -> bool:
        self.calls.append(("permission", args))
        return self.answers.pop(0) if self.answers else False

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
    assert orch.calls == [("propose", ("s1", "worker-1", "/root", "p", "t", None, None))]
    assert (await tools["list_sessions"].handler({}))["content"][0]["text"] == "aucune"

    sub = TurnRequest(session().model_copy(update={"kind": SessionKind.SUB}), "x", None, False, orch)
    (only,) = runner.sdk_tools(sub)
    await only.handler({"summary": "fini"})
    assert orch.calls[-1] == ("result", ("s1", "fini"))


async def test_atelier_et_reglages_dans_les_options(tmp_path) -> None:  # type: ignore[no-untyped-def]
    from pathlib import Path

    from claude_remote.models import Reglages

    claude = Path(tmp_path) / ".claude"
    (claude / "agents").mkdir(parents=True)
    (claude / "agents" / "reseau-serveur-a.md").write_text(
        "---\nname: reseau-serveur-a\ndescription: Le réseau de serveur-a\ntools: Bash, Read\nmodel: sonnet\n"
        "---\nVLAN 10 et 20.\n"
    )
    (claude / "agents" / "liste.md").write_text("---\ndescription: x\ntools:\n  - Read\n  - Grep\n---\nCorps\n")
    (claude / "agents" / "vide.md").write_text("---\nname: vide\n---\n")  # sans consignes : ignoré
    (claude / "agents" / "plie.md").write_text(
        "---\nname: plie\ndescription: >\n  Le stockage\n  de serveur-a.\n---\nZFS.\n"
    )
    (claude / "skills" / "sauvegarde").mkdir(parents=True)
    (claude / "skills" / "sauvegarde" / "SKILL.md").write_text("---\nname: sauvegarde\n---\nrestic")
    (claude / "CLAUDE.md").write_text("# serveur-a\nCluster de calcul.\n")
    # Plugins installés par `claude plugin install` : portée user, ou projet contenant le dossier de travail.
    cache = claude / "plugins" / "cache"
    for nom in ("ponytail", "projet", "ailleurs", "coupe"):
        (cache / nom).mkdir(parents=True)
    installes = {
        "ponytail@ponytail": [{"scope": "user", "installPath": str(cache / "ponytail")}],
        "projet@m": [{"scope": "local", "projectPath": "/root", "installPath": str(cache / "projet")}],
        "ailleurs@m": [{"scope": "local", "projectPath": "/opt/x", "installPath": str(cache / "ailleurs")}],
        "coupe@m": [{"scope": "user", "installPath": str(cache / "coupe")}],
    }
    (claude / "plugins" / "installed_plugins.json").write_text(json.dumps({"version": 2, "plugins": installes}))
    (claude / "settings.json").write_text(json.dumps({"enabledPlugins": {"coupe@m": False}}))

    vus: list[Path] = []
    sdk = FakeSDK(result())

    async def query_fn(*, prompt: str, options: ClaudeAgentOptions) -> AsyncIterator[Any]:
        plugin = Path(options.plugins[0]["path"])
        assert [Path(p["path"]).name for p in options.plugins[1:]] == ["ponytail", "projet"]
        vus.append(plugin)
        assert (plugin / "skills" / "sauvegarde" / "SKILL.md").read_text().endswith("restic")
        assert (plugin / ".claude-plugin" / "plugin.json").is_file()
        async for m in sdk(prompt=prompt, options=options):
            yield m

    reglages = Reglages(model="opus", effort="high", consignes="Pas de redémarrage.")
    s = session().model_copy(update={"reglages": reglages})
    await ClaudeRunner(query_fn=query_fn, maison=Path(tmp_path)).run_turn(TurnRequest(s, "x", None, False), Recorder())
    o = sdk.options
    assert o is not None
    assert o.model == "opus" and o.effort == "high" and o.skills == "all" and o.setting_sources == []
    assert o.agents is not None and sorted(o.agents) == ["liste", "plie", "reseau-serveur-a"]
    assert o.agents["plie"].description == "Le stockage de serveur-a."  # description sur plusieurs lignes (YAML >)
    a = o.agents["reseau-serveur-a"]
    assert (a.description, a.prompt, a.tools, a.model) == (
        "Le réseau de serveur-a",
        "VLAN 10 et 20.",
        ["Bash", "Read"],
        "sonnet",
    )
    assert o.agents["liste"].tools == ["Read", "Grep"]
    append = o.system_prompt["append"]  # type: ignore[index]
    assert "Cluster de calcul." in append and "Pas de redémarrage." in append and "session principale" in append
    assert not vus[0].exists()  # le plugin du tour est retiré après le tour

    # Sans l'atelier : ni agents, ni skills, ni documentation de la machine.
    sdk2 = FakeSDK(result())
    s2 = session().model_copy(update={"reglages": Reglages(atelier=False)})
    await ClaudeRunner(query_fn=sdk2, maison=Path(tmp_path)).run_turn(TurnRequest(s2, "x", None, False), Recorder())
    o2 = sdk2.options
    assert o2 is not None and o2.agents is None and o2.plugins == [] and o2.skills is None
    assert "Cluster" not in o2.system_prompt["append"]  # type: ignore[index]


def test_skills_copiees_quand_le_lien_est_refuse(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    """Sous Windows sans droit d'administration, un lien symbolique est refusé (WinError 1314) : les skills
    sont copiées, et la copie disparaît après le tour."""
    from claude_remote.claude_runner import plugin_skills

    skills = tmp_path / "skills"
    (skills / "disque").mkdir(parents=True)
    (skills / "disque" / "SKILL.md").write_text("---\nname: disque\n---\n")

    def refuse(*_a: object, **_k: object) -> None:
        raise OSError(1314, "Le client ne dispose pas d'un privilège nécessaire")

    monkeypatch.setattr(Path, "symlink_to", refuse)
    with plugin_skills(skills) as racine:
        assert racine is not None
        assert (racine / "skills" / "disque" / "SKILL.md").read_text().startswith("---")
        assert not (racine / "skills").is_symlink()
    assert not racine.exists()
    assert (skills / "disque" / "SKILL.md").is_file()  # l'original n'est pas touché


async def test_session_claude_remote_charge_le_depot(tmp_path) -> None:  # type: ignore[no-untyped-def]
    """La session « Claude Remote » lit le CLAUDE.md et les skills du dépôt (son dossier de travail)."""
    from pathlib import Path

    from claude_remote.models import Reglages

    depot = Path(tmp_path) / "depot"
    (depot / ".claude" / "skills" / "graphify").mkdir(parents=True)
    (depot / ".claude" / "skills" / "graphify" / "SKILL.md").write_text("---\nname: graphify\n---\ngraphe")
    (depot / "CLAUDE.md").write_text("# claude-remote\nRègles du dépôt.\n")
    vus: list[str] = []
    sdk = FakeSDK(result())

    async def query_fn(*, prompt: str, options: ClaudeAgentOptions) -> AsyncIterator[Any]:
        for p in options.plugins:
            racine = Path(p["path"])
            vus.append(json.loads((racine / ".claude-plugin" / "plugin.json").read_text())["name"])
            if vus[-1] == "depot":
                assert (racine / "skills" / "graphify" / "SKILL.md").read_text().endswith("graphe")
        async for m in sdk(prompt=prompt, options=options):
            yield m

    s = session().model_copy(update={"kind": SessionKind.APP, "cwd": str(depot), "reglages": Reglages(atelier=False)})
    await ClaudeRunner(query_fn=query_fn, maison=Path(tmp_path)).run_turn(TurnRequest(s, "x", None, False), Recorder())
    assert vus == ["depot"]
    o = sdk.options
    assert o is not None and isinstance(o.system_prompt, dict)
    assert "session « Claude Remote »" in o.system_prompt["append"] and "Règles du dépôt." in o.system_prompt["append"]


async def test_contexte_et_compaction() -> None:
    usage = {
        "input_tokens": 12,
        "cache_read_input_tokens": 40_000,
        "cache_creation_input_tokens": 900,
        "output_tokens": 300,
    }
    fin = ResultMessage(
        subtype="success",
        duration_ms=1,
        duration_api_ms=1,
        is_error=False,
        num_turns=3,
        session_id="sdk-1",
        total_cost_usd=0.12,
        usage={
            "input_tokens": 30,
            "output_tokens": 800,
            "cache_read_input_tokens": 90_000,
            "cache_creation_input_tokens": 5_000,
        },
        model_usage={"claude-sonnet-5-5": {"contextWindow": 200_000}},  # type: ignore[typeddict-item]
    )
    sdk = FakeSDK(
        SystemMessage(subtype="init", data={"session_id": "sdk-1"}),
        AssistantMessage(content=[TextBlock("Avant.")], model="claude-sonnet-5-5", usage={"input_tokens": 150_000}),
        SystemMessage(
            subtype="compact_boundary", data={"compact_metadata": {"trigger": "auto", "pre_tokens": 160_000}}
        ),
        AssistantMessage(content=[TextBlock("x")], model="m", parent_tool_use_id="t9", usage={"input_tokens": 5}),
        AssistantMessage(content=[TextBlock("Après.")], model="claude-sonnet-5-5", usage=usage),
        fin,
    )
    rec = Recorder()
    await ClaudeRunner(query_fn=sdk).run_turn(TurnRequest(session(), "go", None, False), rec)
    assert (EventType.COMPACTION, {"declencheur": "auto", "avant": 160_000}) in rec.events
    assert rec.events[-1] == (
        EventType.CONTEXTE,
        {
            "modele": "claude-sonnet-5-5",
            "occupe": 41_212,  # le dernier appel du fil principal, pas celui du sous-agent
            "fenetre": 200_000,
            "entree": 30,
            "sortie": 800,
            "cache_lu": 90_000,
            "cache_cree": 5_000,
            "cout_usd": 0.12,
        },
    )


async def test_modele_et_effort_relus_a_chaque_tour() -> None:
    s = session().model_copy(
        update={"reglages": session().reglages.model_copy(update={"model": "claude-haiku-5-5", "effort": "low"})}
    )
    sdk = FakeSDK(SystemMessage(subtype="init", data={"session_id": "sdk-1"}), result())
    await ClaudeRunner(query_fn=sdk, model="claude-opus-5-5").run_turn(TurnRequest(s, "go", "sdk-1", False), Recorder())
    assert sdk.options is not None
    assert (sdk.options.model, sdk.options.effort, sdk.options.resume) == ("claude-haiku-5-5", "low", "sdk-1")
