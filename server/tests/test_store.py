import pytest

from claude_remote.models import EventType, Session, SessionKind, SessionStatus
from claude_remote.store import Store, now


def _session(id_: str, parent: str | None = None) -> Session:
    return Session(
        id=id_,
        title="t",
        kind=SessionKind.SUB if parent else SessionKind.PRINCIPAL,
        machine_id="main",
        parent_id=parent,
        cwd="/root",
        permission_mode="default",
        status=SessionStatus.WAITING_INPUT,
        created_at=now(),
    )


def test_machines_listed_contact_first(store: Store) -> None:
    assert [m.id for m in store.list_machines()] == ["main", "worker-1"]
    assert store.get_machine("worker-1").ssh_target == "root@10.0.0.2"  # type: ignore[union-attr]
    assert store.get_machine("nope") is None


def test_events_numbered_per_session(store: Store) -> None:
    store.add_session(_session("a"))
    store.add_session(_session("b", parent="a"))
    store.add_event("a", EventType.USER_MESSAGE, {"text": "état du RAID ?"})
    store.add_event("b", EventType.USER_MESSAGE, {"text": "x"})
    e = store.add_event("a", EventType.ASSISTANT_MESSAGE, {"text": "md0 sain [UU]"})
    assert e.seq == 2
    assert [ev.payload["text"] for ev in store.list_events("a")] == ["état du RAID ?", "md0 sain [UU]"]
    assert [ev.seq for ev in store.list_events("a", after=1)] == [2]
    assert store.count_events("b") == 1


def test_update_only_mutable_fields(store: Store) -> None:
    store.add_session(_session("a"))
    s = store.update_session("a", status=SessionStatus.RUNNING, sdk_session_id="sdk-1")
    assert (s.status, s.sdk_session_id) == (SessionStatus.RUNNING, "sdk-1")
    with pytest.raises(ValueError):
        store.update_session("a", machine_id="b")
    store.add_session(_session("b"))
    assert store.update_session("a", parent_id="b").parent_id == "b"  # rattachée à une autre à la clôture


def test_session_needs_known_machine(store: Store) -> None:
    bad = _session("a").model_copy(update={"machine_id": "inconnue"})
    with pytest.raises(Exception, match="FOREIGN KEY"):
        store.add_session(bad)


def test_file_database_survives_reopen(tmp_path) -> None:  # type: ignore[no-untyped-def]
    path = tmp_path / "cr.db"
    s = Store(path)
    from claude_remote.models import Machine, MachineRole

    s.add_machine(Machine(id="main", name="main", role=MachineRole.CONTACT))
    s.close()
    assert Store(path).get_machine("main") is not None


def test_old_database_gets_the_jump_host_column(tmp_path) -> None:  # type: ignore[no-untyped-def]
    import sqlite3

    path = tmp_path / "ancienne.db"
    db = sqlite3.connect(path)
    db.execute(
        "CREATE TABLE machines (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, ssh_target TEXT, "
        "claude_code_version TEXT, last_seen TEXT)"
    )
    db.execute("INSERT INTO machines (id, name, role, ssh_target) VALUES ('w', 'w', 'relay', 'root@x')")
    db.commit()
    db.close()
    m = Store(path).get_machine("w")
    assert m is not None and m.ssh_target == "root@x" and m.ssh_via is None


def test_old_database_gets_the_runs_on_column(tmp_path) -> None:  # type: ignore[no-untyped-def]
    import sqlite3

    path = tmp_path / "ancienne.db"
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE machines (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL)")
    db.execute(
        "CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, machine_id TEXT NOT NULL,"
        " parent_id TEXT, cwd TEXT NOT NULL, permission_mode TEXT NOT NULL, status TEXT NOT NULL, fork_point INTEGER,"
        " sdk_session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT)"
    )
    db.execute("INSERT INTO machines VALUES ('main', 'main', 'contact')")
    db.execute(
        "INSERT INTO sessions VALUES ('s', 't', 'principal', 'main', NULL, '/root', 'default', 'done', NULL, NULL,"
        " '2026-01-01', NULL)"
    )
    db.commit()
    db.close()
    s = Store(path).get_session("s")
    assert s is not None and s.runs_on is None
    assert s.reglages.atelier and s.reglages.model is None  # réglages par défaut pour une session d'avant
