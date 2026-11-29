"""Stockage SQLite : machines, sessions, événements, demandes d'accord.

Un seul fichier, facile à sauvegarder. Aucun identifiant de connexion Claude n'y est
jamais écrit : ils restent dans le stockage de Claude Code sur chaque machine.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .models import (
    Approval,
    ApprovalDecision,
    CatalogueElement,
    CleSsh,
    EntreeJournal,
    Event,
    EventType,
    Machine,
    MachineKind,
    MachineRole,
    MembreEquipe,
    Mesure,
    Reglages,
    Session,
    SessionKind,
    SessionStatus,
    Tache,
    Variante,
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS machines (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    ssh_target TEXT,
    ssh_via TEXT,
    kind TEXT,
    parent_id TEXT,
    claude_code_version TEXT,
    claude_connecte INTEGER,
    last_seen TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    machine_id TEXT NOT NULL REFERENCES machines(id),
    parent_id TEXT REFERENCES sessions(id),
    cwd TEXT NOT NULL,
    permission_mode TEXT NOT NULL,
    status TEXT NOT NULL,
    fork_point INTEGER,
    sdk_session_id TEXT,
    runs_on TEXT,
    reglages TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_parent ON sessions(parent_id);
CREATE TABLE IF NOT EXISTS events (
    session_id TEXT NOT NULL REFERENCES sessions(id),
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS catalogue (
    genre TEXT NOT NULL,
    nom TEXT NOT NULL,
    description TEXT NOT NULL,
    version TEXT,
    source TEXT NOT NULL,
    contenu TEXT NOT NULL,
    maj TEXT NOT NULL,
    PRIMARY KEY (genre, nom)
);
CREATE TABLE IF NOT EXISTS variantes (
    agent TEXT NOT NULL,
    serveur TEXT NOT NULL,
    consignes TEXT NOT NULL,
    noeuds INTEGER NOT NULL DEFAULT 0,
    maj TEXT NOT NULL,
    PRIMARY KEY (agent, serveur)
);
-- Dossiers de projet où l'app a installé une skill ou un agent (le ~/.claude du compte est toujours lu).
CREATE TABLE IF NOT EXISTS installations (
    machine_id TEXT NOT NULL,
    dossier TEXT NOT NULL,
    PRIMARY KEY (machine_id, dossier)
);
-- Sélection de claude-remote déjà semée dans le catalogue (version) : retirée par la personne, elle ne revient pas.
CREATE TABLE IF NOT EXISTS selection (
    genre TEXT NOT NULL,
    nom TEXT NOT NULL,
    version TEXT NOT NULL,
    PRIMARY KEY (genre, nom)
);
-- Clés publiques SSH gardées par l'app pour les installer sur les machines (jamais de clé privée).
CREATE TABLE IF NOT EXISTS cles_ssh (
    nom TEXT PRIMARY KEY,
    publique TEXT NOT NULL,
    empreinte TEXT NOT NULL,
    maj TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    command TEXT NOT NULL,
    reason TEXT NOT NULL,
    decision TEXT,
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL
);
-- Supervision : historique des machines (une ligne par relevé), journal des actions, alertes en sourdine.
CREATE TABLE IF NOT EXISTS mesures (
    machine_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    cpu REAL NOT NULL,
    ram REAL NOT NULL,
    disque REAL NOT NULL,
    rx INTEGER NOT NULL,
    tx INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mesures_machine_ts ON mesures (machine_id, ts);
CREATE TABLE IF NOT EXISTS journal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    qui TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    action TEXT NOT NULL,
    statut TEXT NOT NULL,
    sortie TEXT NOT NULL DEFAULT '',
    session_id TEXT,
    fin TEXT
);
-- Équipe Claude : par serveur et par domaine, la session dédiée, ses skills, son contexte et sa mémoire.
CREATE TABLE IF NOT EXISTS equipe (
    serveur_id TEXT NOT NULL,
    domaine TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (serveur_id, domaine)
);
-- Tâches d'un environnement (le serveur et ses nœuds) ; leurs exécutions sont des sessions (sessions.tache_id).
CREATE TABLE IF NOT EXISTS taches (
    id TEXT PRIMARY KEY,
    serveur_id TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sourdines (
    id TEXT PRIMARY KEY,
    jusqu_a TEXT NOT NULL
);
"""


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class Store:
    def __init__(self, path: str | Path = ":memory:") -> None:
        self._db = sqlite3.connect(str(path), check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA foreign_keys = ON")
        if str(path) != ":memory:":
            self._db.execute("PRAGMA journal_mode = WAL")
        self._db.executescript(SCHEMA)
        cols = {r["name"] for r in self._db.execute("PRAGMA table_info(sessions)")}
        if "updated_at" not in cols:  # base créée avant le jalon 3
            self._db.execute("ALTER TABLE sessions ADD COLUMN updated_at TEXT")
        if "runs_on" not in cols:  # base créée avant les sessions de nœud menées par leur serveur
            self._db.execute("ALTER TABLE sessions ADD COLUMN runs_on TEXT")
        if "reglages" not in cols:  # base créée avant les réglages de session
            self._db.execute("ALTER TABLE sessions ADD COLUMN reglages TEXT")
        if "tache_id" not in cols:  # base créée avant les tâches d'environnement
            self._db.execute("ALTER TABLE sessions ADD COLUMN tache_id TEXT")
        cols = {r["name"] for r in self._db.execute("PRAGMA table_info(approvals)")}
        for col in ("kind TEXT NOT NULL DEFAULT 'tool'", "created_session_id TEXT"):  # jalon 4
            if col.split()[0] not in cols:
                self._db.execute(f"ALTER TABLE approvals ADD COLUMN {col}")
        cols = {r["name"] for r in self._db.execute("PRAGMA table_info(machines)")}
        for col in ("ssh_via", "kind", "parent_id"):  # base créée avant les rebonds et les types de machines
            if col not in cols:
                self._db.execute(f"ALTER TABLE machines ADD COLUMN {col} TEXT")
        if "claude_connecte" not in cols:  # base créée avant l'état de connexion de Claude Code
            self._db.execute("ALTER TABLE machines ADD COLUMN claude_connecte INTEGER")
        self._lock = threading.Lock()

    def close(self) -> None:
        self._db.close()

    # --- machines -------------------------------------------------------------------
    def add_machine(self, m: Machine) -> Machine:
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO machines (id, name, role, ssh_target, ssh_via, kind, parent_id, claude_code_version) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    m.id,
                    m.name,
                    m.role.value,
                    m.ssh_target,
                    m.ssh_via,
                    m.kind.value if m.kind else None,
                    m.parent_id,
                    m.claude_code_version,
                ),
            )
        return m

    def set_ssh_target(self, machine_id: str, ssh_target: str | None, ssh_via: str | None = None) -> None:
        with self._lock, self._db:
            self._db.execute(
                "UPDATE machines SET ssh_target = ?, ssh_via = ? WHERE id = ?", (ssh_target, ssh_via, machine_id)
            )

    def set_machine_seen(
        self, machine_id: str, claude_code_version: str | None, claude_connecte: bool | None = None
    ) -> None:
        """Après un test de connexion réussi : version de Claude Code, sa connexion et date de dernière vue."""
        with self._lock, self._db:
            self._db.execute(
                "UPDATE machines SET claude_code_version = ?, claude_connecte = ?, last_seen = ? WHERE id = ?",
                (claude_code_version, claude_connecte, now(), machine_id),
            )

    # --- catalogue ------------------------------------------------------------------
    def list_catalogue(self) -> list[CatalogueElement]:
        rows = self._db.execute("SELECT * FROM catalogue ORDER BY genre, nom").fetchall()
        return [CatalogueElement(**dict(r)) for r in rows]

    def get_catalogue(self, genre: str, nom: str) -> CatalogueElement | None:
        r = self._db.execute("SELECT * FROM catalogue WHERE genre = ? AND nom = ?", (genre, nom)).fetchone()
        return CatalogueElement(**dict(r)) if r else None

    def put_catalogue(self, e: CatalogueElement) -> CatalogueElement:
        e = e.model_copy(update={"maj": now()})
        with self._lock, self._db:
            self._db.execute(
                "INSERT OR REPLACE INTO catalogue (genre, nom, description, version, source, contenu, maj) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (e.genre, e.nom, e.description, e.version, e.source, e.contenu, e.maj),
            )
        return e

    def selection_semee(self) -> dict[tuple[str, str], str]:
        rows = self._db.execute("SELECT * FROM selection").fetchall()
        return {(r["genre"], r["nom"]): r["version"] for r in rows}

    def marquer_semee(self, genre: str, nom: str, version: str) -> None:
        with self._lock, self._db:
            self._db.execute("INSERT OR REPLACE INTO selection VALUES (?, ?, ?)", (genre, nom, version))

    def delete_catalogue(self, genre: str, nom: str) -> bool:
        with self._lock, self._db:
            cur = self._db.execute("DELETE FROM catalogue WHERE genre = ? AND nom = ?", (genre, nom))
        return cur.rowcount > 0

    def variantes(self, agent: str | None = None) -> list[tuple[str, Variante]]:
        """(agent, variante), pour un agent ou pour tous."""
        sql, args = "SELECT * FROM variantes", list[str]()
        if agent is not None:
            sql, args = sql + " WHERE agent = ?", [agent]
        rows = self._db.execute(sql + " ORDER BY agent, serveur", args).fetchall()
        return [
            (
                r["agent"],
                Variante(serveur=r["serveur"], consignes=r["consignes"], noeuds=bool(r["noeuds"]), maj=r["maj"]),
            )
            for r in rows
        ]

    def put_variante(self, agent: str, v: Variante) -> Variante:
        v = v.model_copy(update={"maj": now()})
        with self._lock, self._db:
            self._db.execute(
                "INSERT OR REPLACE INTO variantes (agent, serveur, consignes, noeuds, maj) VALUES (?, ?, ?, ?, ?)",
                (agent, v.serveur, v.consignes, int(v.noeuds), v.maj),
            )
        return v

    def delete_variante(self, agent: str, serveur: str) -> bool:
        with self._lock, self._db:
            cur = self._db.execute("DELETE FROM variantes WHERE agent = ? AND serveur = ?", (agent, serveur))
        return cur.rowcount > 0

    def cles(self) -> list[CleSsh]:
        rows = self._db.execute("SELECT * FROM cles_ssh ORDER BY nom").fetchall()
        return [CleSsh(nom=r["nom"], publique=r["publique"], empreinte=r["empreinte"], maj=r["maj"]) for r in rows]

    def put_cle(self, c: CleSsh) -> CleSsh:
        c = c.model_copy(update={"maj": now()})
        with self._lock, self._db:
            self._db.execute(
                "INSERT OR REPLACE INTO cles_ssh (nom, publique, empreinte, maj) VALUES (?, ?, ?, ?)",
                (c.nom, c.publique, c.empreinte, c.maj),
            )
        return c

    def delete_cle(self, nom: str) -> bool:
        with self._lock, self._db:
            cur = self._db.execute("DELETE FROM cles_ssh WHERE nom = ?", (nom,))
        return cur.rowcount > 0

    def add_installation(self, machine_id: str, dossier: str) -> None:
        with self._lock, self._db:
            self._db.execute("INSERT OR IGNORE INTO installations VALUES (?, ?)", (machine_id, dossier))

    def dossiers_installation(self, machine_id: str) -> list[str]:
        rows = self._db.execute(
            "SELECT dossier FROM installations WHERE machine_id = ? ORDER BY dossier", (machine_id,)
        )
        return [r["dossier"] for r in rows]

    def delete_machine(self, machine_id: str) -> None:
        """Retire une machine. Refusé (sqlite3.IntegrityError) si des sessions s'y rattachent."""
        with self._lock, self._db:
            self._db.execute("DELETE FROM machines WHERE id = ?", (machine_id,))

    def get_machine(self, machine_id: str) -> Machine | None:
        row = self._db.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        return _machine(row) if row else None

    def list_machines(self) -> list[Machine]:
        rows = self._db.execute("SELECT * FROM machines ORDER BY role, id").fetchall()
        return [_machine(r) for r in rows]

    # --- sessions -------------------------------------------------------------------
    def add_session(self, s: Session) -> Session:
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO sessions (id, title, kind, machine_id, parent_id, cwd, permission_mode, status,"
                " fork_point, sdk_session_id, runs_on, reglages, tache_id, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    s.id,
                    s.title,
                    s.kind.value,
                    s.machine_id,
                    s.parent_id,
                    s.cwd,
                    s.permission_mode,
                    s.status.value,
                    s.fork_point,
                    s.sdk_session_id,
                    s.runs_on,
                    s.reglages.model_dump_json(),
                    s.tache_id,
                    s.created_at,
                    s.updated_at or s.created_at,
                ),
            )
        return s

    def get_session(self, session_id: str) -> Session | None:
        row = self._db.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        return _session(row) if row else None

    def list_sessions(self) -> list[Session]:
        rows = self._db.execute("SELECT * FROM sessions ORDER BY created_at, rowid").fetchall()
        return [_session(r) for r in rows]

    def delete_sessions(self, ids: list[str]) -> None:
        """Supprime des sessions avec leurs événements et demandes d'accord."""
        if not ids:
            return
        marks = ",".join("?" * len(ids))
        with self._lock, self._db:
            self._db.execute(f"DELETE FROM events WHERE session_id IN ({marks})", ids)
            self._db.execute(f"DELETE FROM approvals WHERE session_id IN ({marks})", ids)
            self._db.execute(f"DELETE FROM sessions WHERE id IN ({marks})", ids)

    def update_session(self, session_id: str, **fields: Any) -> Session:
        allowed = {"status", "sdk_session_id", "title", "parent_id", "reglages"}
        unknown = set(fields) - allowed
        if unknown:
            raise ValueError(f"champs non modifiables : {sorted(unknown)}")
        values = {
            k: v.value if isinstance(v, SessionStatus) else v.model_dump_json() if isinstance(v, Reglages) else v
            for k, v in fields.items()
        }
        values["updated_at"] = now()
        sets = ", ".join(f"{k} = ?" for k in values)
        with self._lock, self._db:
            self._db.execute(f"UPDATE sessions SET {sets} WHERE id = ?", (*values.values(), session_id))
        s = self.get_session(session_id)
        if s is None:
            raise KeyError(session_id)
        return s

    # --- tâches d'environnement ----------------------------------------------------------
    def taches(self, serveur_id: str | None = None) -> list[Tache]:
        filtre = " WHERE serveur_id = ?" if serveur_id is not None else ""
        args = (serveur_id,) if serveur_id is not None else ()
        rows = self._db.execute(f"SELECT data FROM taches{filtre} ORDER BY rowid", args).fetchall()
        return [Tache.model_validate_json(r["data"]) for r in rows]

    def get_tache(self, tache_id: str) -> Tache | None:
        row = self._db.execute("SELECT data FROM taches WHERE id = ?", (tache_id,)).fetchone()
        return Tache.model_validate_json(row["data"]) if row else None

    def put_tache(self, t: Tache) -> Tache:
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO taches (id, serveur_id, data) VALUES (?, ?, ?)"
                " ON CONFLICT (id) DO UPDATE SET serveur_id = excluded.serveur_id, data = excluded.data",
                (t.id, t.serveur_id, t.model_dump_json()),
            )
        return t

    def delete_tache(self, tache_id: str) -> bool:
        """Supprime la tâche ; ses exécutions passées restent dans l'arbre des sessions."""
        with self._lock, self._db:
            n = self._db.execute("DELETE FROM taches WHERE id = ?", (tache_id,)).rowcount
            self._db.execute("UPDATE sessions SET tache_id = NULL WHERE tache_id = ?", (tache_id,))
        return n > 0

    # --- événements -----------------------------------------------------------------
    def add_event(self, session_id: str, type_: EventType, payload: dict[str, Any]) -> Event:
        created = now()
        with self._lock, self._db:
            row = self._db.execute(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM events WHERE session_id = ?", (session_id,)
            ).fetchone()
            seq = int(row[0])
            self._db.execute(
                "INSERT INTO events (session_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
                (session_id, seq, type_.value, json.dumps(payload, ensure_ascii=False), created),
            )
            self._db.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (created, session_id))
        return Event(session_id=session_id, seq=seq, type=type_, payload=payload, created_at=created)

    def list_events(self, session_id: str, after: int = 0) -> list[Event]:
        rows = self._db.execute(
            "SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq", (session_id, after)
        ).fetchall()
        return [
            Event(
                session_id=r["session_id"],
                seq=r["seq"],
                type=EventType(r["type"]),
                payload=json.loads(r["payload"]),
                created_at=r["created_at"],
            )
            for r in rows
        ]

    def activite(self) -> dict[str, tuple[list[str], list[str], int]]:
        """Par session : sous-agents lancés, skills utilisées et nombre d'appels d'outils."""
        rows = self._db.execute(
            "SELECT session_id, json_extract(payload, '$.name') AS nom,"
            " json_extract(payload, '$.input.subagent_type') AS agent,"
            " json_extract(payload, '$.input.skill') AS skill"
            " FROM events WHERE type = ?",
            (EventType.TOOL.value,),
        ).fetchall()
        agents: dict[str, set[str]] = {}
        skills: dict[str, set[str]] = {}
        outils: dict[str, int] = {}
        for r in rows:
            sid = r["session_id"]
            outils[sid] = outils.get(sid, 0) + 1
            if r["nom"] in ("Agent", "Task"):
                agents.setdefault(sid, set()).add(str(r["agent"] or "general-purpose"))
            elif r["nom"] == "Skill" and r["skill"]:
                skills.setdefault(sid, set()).add(str(r["skill"]))
        return {sid: (sorted(agents.get(sid, ())), sorted(skills.get(sid, ())), n) for sid, n in outils.items()}

    def tokens(self) -> dict[str, int]:
        """Par session : tokens consommés depuis le début (entrée, cache écrit et lu, sortie), selon les
        comptes rendus de fin de tour."""
        rows = self._db.execute(
            "SELECT session_id, SUM(COALESCE(json_extract(payload, '$.entree'), 0)"
            " + COALESCE(json_extract(payload, '$.sortie'), 0) + COALESCE(json_extract(payload, '$.cache_lu'), 0)"
            " + COALESCE(json_extract(payload, '$.cache_cree'), 0)) AS n"
            " FROM events WHERE type = ? GROUP BY session_id",
            (EventType.CONTEXTE.value,),
        ).fetchall()
        return {r["session_id"]: int(r["n"] or 0) for r in rows}

    def count_events(self, session_id: str) -> int:
        row = self._db.execute("SELECT COUNT(*) FROM events WHERE session_id = ?", (session_id,)).fetchone()
        return int(row[0])

    def has_event(self, session_id: str, type_: EventType) -> bool:
        row = self._db.execute(
            "SELECT 1 FROM events WHERE session_id = ? AND type = ? LIMIT 1", (session_id, type_.value)
        ).fetchone()
        return row is not None

    # --- demandes d'accord ----------------------------------------------------------
    def add_approval(self, session_id: str, kind: str, details: dict[str, Any]) -> Approval:
        created = now()
        with self._lock, self._db:
            cur = self._db.execute(
                "INSERT INTO approvals (session_id, kind, command, reason, created_at) VALUES (?, ?, ?, ?, ?)",
                (session_id, kind, json.dumps(details, ensure_ascii=False), kind, created),
            )
        approval = self.get_approval(int(cur.lastrowid or 0))
        assert approval is not None
        return approval

    def get_approval(self, approval_id: int) -> Approval | None:
        row = self._db.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
        return _approval(row) if row else None

    def list_approvals(self, pending_only: bool = False) -> list[Approval]:
        sql = "SELECT * FROM approvals" + (" WHERE decision IS NULL" if pending_only else "") + " ORDER BY id"
        return [_approval(r) for r in self._db.execute(sql).fetchall()]

    def decide_approval(self, approval_id: int, decision: ApprovalDecision, by: str = "admin") -> Approval | None:
        """Enregistre la décision, une seule fois : renvoie None si elle était déjà prise."""
        with self._lock, self._db:
            cur = self._db.execute(
                "UPDATE approvals SET decision = ?, decided_by = ?, decided_at = ? WHERE id = ? AND decision IS NULL",
                (decision.value, by, now(), approval_id),
            )
        return self.get_approval(approval_id) if cur.rowcount else None

    def set_approval_session(self, approval_id: int, session_id: str) -> None:
        with self._lock, self._db:
            self._db.execute("UPDATE approvals SET created_session_id = ? WHERE id = ?", (session_id, approval_id))

    # --- équipe Claude ----------------------------------------------------------------
    def membres(self) -> list[MembreEquipe]:
        return [MembreEquipe.model_validate_json(r["data"]) for r in self._db.execute("SELECT data FROM equipe")]

    def put_membre(self, m: MembreEquipe) -> MembreEquipe:
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO equipe (serveur_id, domaine, data) VALUES (?, ?, ?)"
                " ON CONFLICT(serveur_id, domaine) DO UPDATE SET data = excluded.data",
                (m.serveur_id, m.domaine, m.model_dump_json()),
            )
        return m

    # --- supervision ------------------------------------------------------------------
    def ajouter_mesure(self, machine_id: str, m: Mesure) -> None:
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO mesures (machine_id, ts, cpu, ram, disque, rx, tx) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (machine_id, m.ts, m.cpu, m.ram, m.disque, m.rx_octets, m.tx_octets),
            )

    def mesures(self, machine_id: str, depuis: str) -> list[Mesure]:
        rows = self._db.execute(
            "SELECT * FROM mesures WHERE machine_id = ? AND ts >= ? ORDER BY ts", (machine_id, depuis)
        ).fetchall()
        return [
            Mesure(ts=r["ts"], cpu=r["cpu"], ram=r["ram"], disque=r["disque"], rx_octets=r["rx"], tx_octets=r["tx"])
            for r in rows
        ]

    def purger_mesures(self, avant: str) -> None:
        with self._lock, self._db:
            self._db.execute("DELETE FROM mesures WHERE ts < ?", (avant,))

    def ajouter_journal(self, qui: str, machine_id: str, action: str, session_id: str | None = None) -> EntreeJournal:
        with self._lock, self._db:
            cur = self._db.execute(
                "INSERT INTO journal (ts, qui, machine_id, action, statut, session_id)"
                " VALUES (?, ?, ?, ?, 'en_cours', ?)",
                (now(), qui, machine_id, action, session_id),
            )
        entree = self.entree_journal(int(cur.lastrowid or 0))
        assert entree is not None
        return entree

    def finir_journal(self, entree_id: int, statut: str, sortie: str) -> None:
        with self._lock, self._db:
            self._db.execute(
                "UPDATE journal SET statut = ?, sortie = ?, fin = ? WHERE id = ?", (statut, sortie, now(), entree_id)
            )

    def entree_journal(self, entree_id: int) -> EntreeJournal | None:
        row = self._db.execute("SELECT * FROM journal WHERE id = ?", (entree_id,)).fetchone()
        return EntreeJournal(**dict(row)) if row else None

    def journal(self, limite: int = 200, machine_id: str | None = None) -> list[EntreeJournal]:
        """Les dernières actions, la plus récente d'abord."""
        filtre, args = (" WHERE machine_id = ?", (machine_id,)) if machine_id else ("", ())
        rows = self._db.execute(f"SELECT * FROM journal{filtre} ORDER BY id DESC LIMIT ?", (*args, limite)).fetchall()
        return [EntreeJournal(**dict(r)) for r in rows]

    def sourdines(self, maintenant: str) -> dict[str, str]:
        """Les alertes en sourdine à cet instant, avec leur fin."""
        rows = self._db.execute("SELECT id, jusqu_a FROM sourdines WHERE jusqu_a > ?", (maintenant,)).fetchall()
        return {r["id"]: r["jusqu_a"] for r in rows}

    def mettre_sourdine(self, alerte_id: str, jusqu_a: str | None) -> None:
        """Met une alerte en sourdine jusqu'à `jusqu_a`, ou la réveille si None."""
        with self._lock, self._db:
            if jusqu_a is None:
                self._db.execute("DELETE FROM sourdines WHERE id = ?", (alerte_id,))
            else:
                self._db.execute(
                    "INSERT INTO sourdines (id, jusqu_a) VALUES (?, ?)"
                    " ON CONFLICT(id) DO UPDATE SET jusqu_a = excluded.jusqu_a",
                    (alerte_id, jusqu_a),
                )


def _approval(r: sqlite3.Row) -> Approval:
    return Approval(
        id=r["id"],
        session_id=r["session_id"],
        kind=r["kind"],
        details=json.loads(r["command"]),
        decision=ApprovalDecision(r["decision"]) if r["decision"] else None,
        created_session_id=r["created_session_id"],
        created_at=r["created_at"],
        decided_at=r["decided_at"],
    )


def _machine(r: sqlite3.Row) -> Machine:
    return Machine(
        id=r["id"],
        name=r["name"],
        role=MachineRole(r["role"]),
        ssh_target=r["ssh_target"],
        ssh_via=r["ssh_via"],
        kind=MachineKind(r["kind"]) if r["kind"] else None,
        parent_id=r["parent_id"],
        claude_code_version=r["claude_code_version"],
        claude_connecte=None if r["claude_connecte"] is None else bool(r["claude_connecte"]),
        last_seen=r["last_seen"],
    )


def _session(r: sqlite3.Row) -> Session:
    return Session(
        id=r["id"],
        title=r["title"],
        kind=SessionKind(r["kind"]),
        machine_id=r["machine_id"],
        parent_id=r["parent_id"],
        cwd=r["cwd"],
        permission_mode=r["permission_mode"],
        status=SessionStatus(r["status"]),
        fork_point=r["fork_point"],
        sdk_session_id=r["sdk_session_id"],
        runs_on=r["runs_on"],
        reglages=Reglages.model_validate_json(r["reglages"]) if r["reglages"] else Reglages(),
        tache_id=r["tache_id"],
        created_at=r["created_at"],
        updated_at=r["updated_at"] or r["created_at"],
    )
