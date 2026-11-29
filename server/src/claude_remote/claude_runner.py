"""Exécuteur réel : pilote Claude Code avec le Claude Agent SDK.

Claude Code tourne sur cette machine avec le compte Claude de la personne qui s'y est
connectée (`claude` puis `/login`). L'app ne lit, ne copie et ne transmet jamais ces
identifiants : c'est Claude Code qui les utilise. Aucune clé d'API n'est employée.

Chaque outil passe d'abord par le garde-fou (`guard.py`, jalon 5) : la lecture passe, ce
qui modifie la machine attend l'accord de l'utilisateur, l'irréversible est refusé.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import tempfile
from collections.abc import AsyncIterator, Callable, Iterator, Mapping
from pathlib import Path
from typing import Any

from claude_agent_sdk import (
    AgentDefinition,
    AssistantMessage,
    ClaudeAgentOptions,
    HookContext,
    HookMatcher,
    PermissionResultAllow,
    PermissionResultDeny,
    ResultMessage,
    SystemMessage,
    TextBlock,
    ToolPermissionContext,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
    create_sdk_mcp_server,
    query,
    tool,
)

from .guard import classify
from .models import EventType, SessionKind
from .runner import (
    LIST_SESSIONS,
    RETURN_RESULT,
    START_SUBSESSION,
    TOOL_SERVER,
    Emit,
    RunnerError,
    TurnRequest,
    call_tool,
    gate,
    own_tool_names,
    tools_for,
)

# Une demande d'accord peut attendre longtemps la personne : le hook garde le tour suspendu
# jusqu'à sa réponse. Au-delà, le hook échoue et on_failure="block" refuse l'outil.
PERMISSION_TIMEOUT = 24 * 3600.0

# Ce que Claude Code répond quand il n'est pas connecté ou que sa connexion a expiré.
CONNEXION_PERDUE = re.compile(r"failed to authenticate|oauth|not logged in|/login|invalid api key|\b401\b", re.I)

# Variables qui feraient passer Claude Code sur une clé d'API facturée au lieu de l'abonnement.
API_KEY_VARS = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")

MAX_OUTPUT = 4000  # caractères de sortie d'outil gardés dans l'historique

# Les outils de claude-remote donnés à Claude (jalon 4), selon le type de session.
TOOL_SPECS: dict[str, tuple[str, dict[str, Any]]] = {
    START_SUBSESSION: (
        "Propose à l'utilisateur de lancer une sous-session Claude Code sur une machine du cluster, avec une consigne "
        "courte. Rien n'est lancé sans son accord. Le résultat de la sous-session te sera transmis plus tard "
        "dans cette conversation : termine ton tour après l'appel. Choisis le modèle et l'effort qui suffisent "
        "à la tâche, pour ménager les tokens de l'utilisateur : claude-haiku-5-5 et effort low pour lire, "
        "surveiller ou vérifier un état (RAID, disques, services) ; claude-sonnet-5-5 et effort medium pour des "
        "modifications courantes ; claude-opus-5-5 et effort high seulement pour un diagnostic difficile ou une "
        "opération délicate. L'utilisateur voit ton choix et peut le changer.",
        {
            "type": "object",
            "properties": {
                "machine_id": {"type": "string", "description": "machine cible (voir list_sessions)"},
                "prompt": {"type": "string", "description": "consigne autonome pour la sous-session"},
                "title": {"type": "string", "description": "titre court"},
                "cwd": {"type": "string", "description": "dossier de travail (facultatif)"},
                "model": {
                    "type": "string",
                    "enum": ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"],
                    "description": "modèle de la sous-session (facultatif : sinon celui de cette session)",
                },
                "effort": {
                    "type": "string",
                    "enum": ["low", "medium", "high", "xhigh", "max"],
                    "description": "effort de la sous-session (facultatif)",
                },
            },
            "required": ["machine_id", "prompt", "title"],
        },
    ),
    LIST_SESSIONS: (
        "Liste les machines et les sessions de claude-remote avec leur état.",
        {"type": "object", "properties": {}},
    ),
    RETURN_RESULT: (
        "Renvoie ton résultat à la session principale qui t'a lancée. Une seule fois, quand tu as fini.",
        {
            "type": "object",
            "properties": {"summary": {"type": "string", "description": "résumé court du résultat"}},
            "required": ["summary"],
        },
    ),
}

ROLE_PROMPT = {
    SessionKind.PRINCIPAL: (
        "Tu es la session principale (l'orchestrateur) de claude-remote, l'outil d'administration du cluster. "
        "Pour confier une tâche à une machine, utilise l'outil start_subsession : l'utilisateur doit accepter "
        "chaque lancement. list_sessions donne les machines et les sessions en cours."
    ),
    SessionKind.APP: (
        "Tu es la session « Claude Remote » : tu ne t'occupes que de claude-remote lui-même (son dépôt, son "
        "installation, ses réglages, ses mises à jour, les machines et clés qu'il connaît) et tu réponds aux "
        "questions de la personne sur l'app. Tu ne travailles pas sur les machines des clusters : pour ça, propose "
        "d'ouvrir une session sur la machine. Ton dossier de travail est le dépôt de claude-remote : suis son "
        "CLAUDE.md (graphify query avant de lire le code, relecture ponytail avant une PR)."
    ),
    SessionKind.SUB: (
        "Tu es une sous-session de claude-remote lancée par l'orchestrateur. Quand tu as fini, appelle une "
        "seule fois return_result avec un résumé court."
    ),
}


TAILLE_MAX = 256 * 1024  # un agent ou un CLAUDE.md plus gros n'est pas chargé


def _frontmatter(texte: str) -> tuple[dict[str, Any], str]:
    """Frontmatter YAML simple (clé: valeur, listes « - x ») et corps d'un fichier d'agent."""
    if not texte.startswith("---"):
        return {}, texte
    entete, sep, corps = texte[3:].partition("\n---")
    if not sep:
        return {}, texte
    champs: dict[str, Any] = {}
    cle, bloc = None, False
    for ligne in entete.splitlines():
        if m := re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", ligne):
            cle, valeur = m.group(1), m.group(2).strip().strip("\"'")
            bloc = valeur in (">", "|", ">-", "|-")  # texte sur les lignes suivantes, indentées
            champs[cle] = "" if bloc else valeur
        elif cle and bloc and ligne.startswith((" ", "\t")):
            champs[cle] = f"{champs[cle]} {ligne.strip()}".strip()
        elif cle and (m := re.match(r"^\s+-\s*(.+)$", ligne)):
            precedent = champs.get(cle)
            liste = precedent if isinstance(precedent, list) else []
            champs[cle] = [*liste, m.group(1).strip().strip("\"'")]
    return champs, corps.partition("\n")[2]


def _liste(valeur: Any) -> list[str] | None:
    if isinstance(valeur, list):
        return [str(x) for x in valeur if str(x)]
    if isinstance(valeur, str) and valeur.strip():
        return [x.strip() for x in valeur.strip("[]").split(",") if x.strip()]
    return None


def agents_atelier(dossier: Path) -> dict[str, AgentDefinition]:
    """Les agents de `~/.claude/agents/*.md`, au format de Claude Code, pour l'option `agents` du SDK."""
    agents: dict[str, AgentDefinition] = {}
    if not dossier.is_dir():
        return agents
    for f in sorted(dossier.glob("*.md")):
        with contextlib.suppress(OSError):
            if not f.is_file() or f.stat().st_size > TAILLE_MAX:
                continue
            champs, corps = _frontmatter(f.read_text(encoding="utf-8", errors="replace"))
            nom = str(champs.get("name") or f.stem)
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", nom) or not corps.strip():
                continue
            model = str(champs.get("model") or "") or None
            agents[nom] = AgentDefinition(
                description=str(champs.get("description") or nom),
                prompt=corps.strip(),
                tools=_liste(champs.get("tools")),
                model=model if model and model != "inherit" else None,
            )
    return agents


def documentation_atelier(fichier: Path) -> str | None:
    with contextlib.suppress(OSError):
        if fichier.is_file() and fichier.stat().st_size <= TAILLE_MAX:
            return fichier.read_text(encoding="utf-8", errors="replace").strip() or None
    return None


def plugins_installes(claude: Path, cwd: str) -> list[Path]:
    """Les plugins installés sur la machine avec `claude plugin install` (ponytail, plugins officiels…) :
    portée « user », plus ceux d'un projet qui contient le dossier de travail. Un plugin désactivé dans
    ~/.claude/settings.json reste de côté. Leurs crochets tournent, mais un refus du garde-fou l'emporte
    toujours sur un accord donné par un autre crochet."""
    try:
        installes = json.loads((claude / "plugins" / "installed_plugins.json").read_text()).get("plugins", {})
    except (OSError, ValueError, AttributeError):
        return []
    try:
        actifs = json.loads((claude / "settings.json").read_text()).get("enabledPlugins", {})
    except (OSError, ValueError, AttributeError):
        actifs = {}
    dossier = Path(cwd)
    chemins: list[Path] = []
    for nom, entrees in installes.items() if isinstance(installes, dict) else ():
        if actifs.get(nom) is False:
            continue
        for e in entrees if isinstance(entrees, list) else ():
            projet = e.get("projectPath") if isinstance(e, dict) else None
            ici = e.get("scope") == "user" or (projet and dossier.is_relative_to(projet))
            chemin = Path(str(e.get("installPath", ""))) if ici else None
            if chemin is not None and chemin.is_dir() and chemin not in chemins:
                chemins.append(chemin)
    return chemins


@contextlib.contextmanager
def plugin_skills(dossier: Path, nom: str = "atelier") -> Iterator[Path | None]:
    """Les skills de `~/.claude/skills`, présentées à Claude Code comme un plugin local « atelier » (le temps du
    tour) : on garde `setting_sources=[]`, donc aucun réglage, hook ni règle du disque n'est chargé."""
    try:
        presentes = dossier.is_dir() and any((d / "SKILL.md").is_file() for d in dossier.iterdir() if d.is_dir())
    except OSError:  # dossier illisible : le tour se fait sans les skills plutôt que d'échouer
        presentes = False
    if not presentes:
        yield None
        return
    racine = Path(tempfile.mkdtemp(prefix="claude-remote-atelier-"))
    try:
        (racine / ".claude-plugin").mkdir()
        manifeste = {"name": nom, "description": f"Skills de {dossier}."}
        (racine / ".claude-plugin" / "plugin.json").write_text(json.dumps(manifeste))
        try:
            (racine / "skills").symlink_to(dossier.resolve(), target_is_directory=True)
        except OSError:  # Windows refuse les liens sans droit d'administration (WinError 1314) : une copie
            shutil.copytree(dossier, racine / "skills")
        yield racine
    finally:
        shutil.rmtree(racine, ignore_errors=True)


def mcp_name(name: str) -> str:
    return f"mcp__{TOOL_SERVER}__{name}"


QueryFn = Callable[..., AsyncIterator[Any]]


def api_key_in_env(env: Mapping[str, str] | None = None) -> str | None:
    source: Mapping[str, str] = os.environ if env is None else env
    return next((v for v in API_KEY_VARS if source.get(v)), None)


class ClaudeRunner:
    def __init__(
        self,
        query_fn: QueryFn = query,
        cli_path: str | None = None,
        model: str | None = None,
        maison: Path | None = None,
    ) -> None:
        self._query = query_fn
        self._cli_path = cli_path
        self._model = model
        self._maison = maison  # dossier personnel dont on charge l'atelier (~ par défaut)

    def sdk_tools(self, req: TurnRequest) -> list[Any]:
        """Les outils de claude-remote que ce type de session peut utiliser."""
        orch = req.orchestrator
        names = tools_for(req.session.kind) if orch is not None else ()

        def make(name: str) -> Any:
            description, schema = TOOL_SPECS[name]

            async def handler(args: dict[str, Any]) -> dict[str, Any]:
                assert orch is not None
                text = await call_tool(orch, req.session, name, dict(args))
                return {"content": [{"type": "text", "text": text}]}

            return tool(name, description, schema)(handler)

        return [make(n) for n in names]

    def tool_server(self, req: TurnRequest) -> dict[str, Any]:
        """Serveur MCP en mémoire qui porte ces outils (aucun serveur s'il n'y en a pas)."""
        tools = self.sdk_tools(req)
        return {TOOL_SERVER: create_sdk_mcp_server(TOOL_SERVER, tools=tools)} if tools else {}

    def options(
        self, req: TurnRequest, can_use_tool: Any, pre_tool_use: Any, *plugin: Path | None
    ) -> ClaudeAgentOptions:
        mode = req.session.permission_mode
        if mode == "acceptEdits":
            # C'est le garde-fou qui applique acceptEdits (écritures dans le dossier de travail) :
            # Claude Code, lui, reste en mode par défaut pour ne rien approuver avant lui.
            mode = "default"
        reglages = req.session.reglages
        claude = (self._maison or Path.home()) / ".claude"
        ajouts = [ROLE_PROMPT.get(req.session.kind)]
        agents: dict[str, AgentDefinition] | None = None
        plugins = [p for p in plugin if p is not None]
        if reglages.atelier:
            plugins += plugins_installes(claude, os.path.expanduser(req.session.cwd))
            doc = documentation_atelier(claude / "CLAUDE.md")
            if doc:
                ajouts.append(f"Documentation de cette machine (~/.claude/CLAUDE.md) :\n{doc}")
            agents = agents_atelier(claude / "agents") or None
        if req.session.kind is SessionKind.APP:  # le dépôt de claude-remote : son CLAUDE.md fait foi
            doc = documentation_atelier(Path(os.path.expanduser(req.session.cwd)) / "CLAUDE.md")
            if doc:
                ajouts.append(f"CLAUDE.md du dépôt de claude-remote :\n{doc}")
        if reglages.consignes:
            ajouts.append(f"Consignes de la personne pour cette session :\n{reglages.consignes}")
        append = "\n\n".join(a for a in ajouts if a)
        return ClaudeAgentOptions(
            mcp_servers=self.tool_server(req),
            system_prompt={"type": "preset", "preset": "claude_code", "append": append} if append else None,
            agents=agents,
            plugins=[{"type": "local", "path": str(p)} for p in plugins],
            skills="all" if plugins else None,
            effort=reglages.effort,  # type: ignore[arg-type]
            cwd=os.path.expanduser(req.session.cwd),  # « ~ » vaut le dossier personnel, sous Windows aussi
            permission_mode=mode,  # type: ignore[arg-type]
            resume=req.resume,
            fork_session=req.fork,
            can_use_tool=can_use_tool,
            # Le rappel can_use_tool ne voit pas tout : Claude Code accepte seul certaines commandes Bash
            # qu'il juge sans risque (relevé avec Claude Code 2.1.319). Le hook PreToolUse, lui, passe
            # avant toute décision : c'est lui qui fait foi. on_failure="block" : un hook en échec bloque.
            hooks={
                "PreToolUse": [
                    HookMatcher(matcher=None, hooks=[pre_tool_use], timeout=PERMISSION_TIMEOUT, on_failure="block")
                ]
            },
            # Pas de réglages du disque : aucune règle « allow » ni hook ne contourne notre contrôle.
            setting_sources=[],
            cli_path=self._cli_path,
            model=reglages.model or self._model,
        )

    async def run_turn(self, req: TurnRequest, emit: Emit) -> str:
        if (var := api_key_in_env()) is not None:
            raise RunnerError(f"{var} est défini : claude-remote n'utilise que l'abonnement, jamais une clé d'API")

        approved: set[str] = set()  # appels autorisés par le hook, pour la seconde barrière

        async def pre_tool_use(hook_input: Any, _tool_use_id: str | None, _ctx: HookContext) -> dict[str, Any]:
            tool_name = str(hook_input.get("tool_name", ""))
            tool_input = dict(hook_input.get("tool_input") or {})
            refused = await gate(req, tool_name, tool_input, emit)
            if refused is None:
                approved.add(_key(tool_name, tool_input))
            return {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "allow" if refused is None else "deny",
                    "permissionDecisionReason": refused or "autorisé par claude-remote",
                }
            }

        own = own_tool_names(req.session.kind) if req.orchestrator is not None else frozenset()

        async def can_use_tool(
            tool_name: str, tool_input: dict[str, Any], _ctx: ToolPermissionContext
        ) -> PermissionResultAllow | PermissionResultDeny:
            # Seconde barrière, si jamais Claude Code demandait encore : seul ce que le hook a laissé
            # passer (ou ce que le garde-fou laisse passer seul) est accepté.
            s = req.session
            if (
                tool_name in own
                or _key(tool_name, tool_input) in approved
                or classify(tool_name, tool_input, s.permission_mode, s.cwd).decision == "allow"
            ):
                return PermissionResultAllow()
            message = f"{tool_name} refusé : il n'est pas passé par le garde-fou de claude-remote."
            await emit(EventType.TOOL, {"name": tool_name, "input": tool_input, "denied": True, "reason": message})
            return PermissionResultDeny(message=message)

        sdk_id: str | None = None
        skills = (self._maison or Path.home()) / ".claude" / "skills"
        with contextlib.ExitStack() as pile:
            plugins = []
            if req.session.reglages.atelier:
                plugins.append(pile.enter_context(plugin_skills(skills)))
            if req.session.kind is SessionKind.APP:  # graphify et les autres skills du dépôt
                depot = Path(os.path.expanduser(req.session.cwd)) / ".claude" / "skills"
                plugins.append(pile.enter_context(plugin_skills(depot, "depot")))
            options = self.options(req, can_use_tool, pre_tool_use, *plugins)
            sdk_id = await self._jouer(req, options, emit)
        if sdk_id is None:
            raise RunnerError("Claude Code s'est arrêté sans renvoyer de session (est-il connecté ? lance `claude`)")
        return sdk_id

    async def _jouer(self, req: TurnRequest, options: ClaudeAgentOptions, emit: Emit) -> str | None:
        sdk_id: str | None = None
        dernier: AssistantMessage | None = None  # dernier appel au modèle : il dit ce que contient la fenêtre
        async for msg in self._query(prompt=req.prompt, options=options):
            if isinstance(msg, SystemMessage):
                if msg.subtype == "init" and isinstance(msg.data.get("session_id"), str):
                    sdk_id = msg.data["session_id"]
                elif msg.subtype == "compact_boundary":
                    meta = msg.data.get("compact_metadata") or {}
                    await emit(
                        EventType.COMPACTION,
                        {"declencheur": str(meta.get("trigger") or "auto"), "avant": _entier(meta.get("pre_tokens"))},
                    )
            elif isinstance(msg, AssistantMessage):
                if msg.parent_tool_use_id:  # messages internes d'un sous-agent : pas dans le fil
                    continue
                if msg.usage:
                    dernier = msg
                for block in msg.content:
                    if isinstance(block, TextBlock) and block.text.strip():
                        await emit(EventType.ASSISTANT_MESSAGE, {"text": block.text})
                    elif isinstance(block, ToolUseBlock):
                        await emit(EventType.TOOL, {"id": block.id, "name": block.name, "input": block.input})
            elif isinstance(msg, UserMessage) and isinstance(msg.content, list):
                for block in msg.content:
                    if isinstance(block, ToolResultBlock):
                        await emit(
                            EventType.TOOL_RESULT,
                            {
                                "tool_use_id": block.tool_use_id,
                                "output": _text(block.content)[:MAX_OUTPUT],
                                "is_error": bool(block.is_error),
                            },
                        )
            elif isinstance(msg, ResultMessage):
                sdk_id = msg.session_id or sdk_id
                if msg.usage is not None:
                    await emit(EventType.CONTEXTE, contexte(msg, dernier))
                if msg.is_error:
                    detail = "; ".join(msg.errors or []) or msg.result or msg.subtype
                    if CONNEXION_PERDUE.search(detail):
                        raise RunnerError(
                            "Claude Code n'est pas connecté sur cette machine, ou sa connexion a expiré : écran "
                            "Machines, bouton « Se connecter », avec ton abonnement (ou « claude » puis « /login » "
                            f"dans un terminal). ({detail})"
                        )
                    raise RunnerError(f"Claude Code a échoué : {detail}")
        return sdk_id


def _entier(v: Any) -> int:
    return v if isinstance(v, int) and v >= 0 else 0


def contexte(fin: ResultMessage, dernier: AssistantMessage | None) -> dict[str, Any]:
    """Ce que montre l'app après un tour, comme `/context` dans Claude Code : la fenêtre occupée (le dernier
    appel au modèle relit tout l'historique : ses tokens d'entrée, de cache et de sortie), sa taille, et les
    tokens consommés par le tour entier (tous les appels, sous-agents compris)."""
    u = dernier.usage if dernier and dernier.usage else {}
    occupe = sum(
        _entier(u.get(k))
        for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens")
    )
    modele = dernier.model if dernier else None
    par_modele = fin.model_usage or {}
    infos = par_modele.get(modele or "") or next(iter(par_modele.values()), None)
    t = fin.usage or {}
    return {
        "modele": modele or next(iter(par_modele), None),
        "occupe": occupe,
        "fenetre": _entier(infos.get("contextWindow")) if infos else 0,
        "entree": _entier(t.get("input_tokens")),
        "sortie": _entier(t.get("output_tokens")),
        "cache_lu": _entier(t.get("cache_read_input_tokens")),
        "cache_cree": _entier(t.get("cache_creation_input_tokens")),
        "cout_usd": fin.total_cost_usd if isinstance(fin.total_cost_usd, int | float) else None,
    }


def _key(tool_name: str, tool_input: dict[str, Any]) -> str:
    return tool_name + json.dumps(tool_input, sort_keys=True, ensure_ascii=False, default=str)


def _text(content: str | list[dict[str, Any]] | None) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    return "\n".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
