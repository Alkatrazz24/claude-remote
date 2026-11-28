import type { Machine, Session, SessionEvent } from "./types";

export const machines: Machine[] = [
  { id: "main", name: "main", role: "contact", ssh_target: null, claude_code_version: "2.1.319" },
  { id: "worker-1", name: "worker-1", role: "relay", ssh_target: "root@worker-1", claude_code_version: null },
];

export function session(over: Partial<Session> & { id: string }): Session {
  return {
    title: over.id,
    kind: "independent",
    machine_id: "main",
    parent_id: null,
    cwd: "/root",
    permission_mode: "default",
    status: "waiting_input",
    fork_point: null,
    sdk_session_id: "sdk-" + over.id,
    created_at: "2026-11-27T10:00:00+00:00",
    updated_at: "2026-11-27T10:00:00+00:00",
    ...over,
  };
}

export function ev(seq: number, type: SessionEvent["type"], payload: Record<string, unknown>, sid = "p"): SessionEvent {
  return { session_id: sid, seq, type, payload, created_at: "2026-11-27T10:00:00+00:00" };
}
