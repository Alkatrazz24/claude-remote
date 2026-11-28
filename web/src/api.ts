import type { Approval, Machine, Session, SessionCreate, SessionEvent } from "./types";

/** Préfixe des appels. Servie par le mode client (`/s/<serveur>/`), l'interface parle à ce serveur-là ;
 * servie par le serveur lui-même, elle parle à la racine. */
export function basePath(pathname: string = location.pathname): string {
  const m = /^\/s\/([a-z0-9][a-z0-9-]*)(\/|$)/.exec(pathname);
  return m ? `/s/${m[1]}` : "";
}

const BASE = basePath();
// Un mot de passe par serveur : derrière le mode client, tous les serveurs partagent la même origine.
const TOKEN_KEY = BASE ? `claude-remote-token:${BASE.slice(3)}` : "claude-remote-token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* stockage indisponible : il faudra retaper le mot de passe */
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) {
    let detail = r.statusText;
    try {
      const j = (await r.json()) as { detail?: unknown };
      if (typeof j.detail === "string") detail = j.detail;
      else if (Array.isArray(j.detail)) detail = "demande invalide";
    } catch {
      /* corps vide */
    }
    throw new ApiError(r.status, detail);
  }
  return (await r.json()) as T;
}

export const api = {
  health: () => call<{ status: string; version: string; auth: boolean }>("GET", "/api/health"),
  machines: () => call<Machine[]>("GET", "/api/machines"),
  sessions: () => call<Session[]>("GET", "/api/sessions"),
  events: (id: string, after = 0) => call<SessionEvent[]>("GET", `/api/sessions/${id}/events?after=${after}`),
  create: (data: SessionCreate) => call<Session>("POST", "/api/sessions", data),
  send: (id: string, text: string) => call<Session>("POST", `/api/sessions/${id}/messages`, { text }),
  approvals: (pending = false) => call<Approval[]>("GET", `/api/approvals${pending ? "?pending=true" : ""}`),
  decide: (id: number, decision: "approved" | "denied") =>
    call<Approval>("POST", `/api/approvals/${id}`, { decision }),
  fork: (id: string, prompt?: string) => call<Session>("POST", `/api/sessions/${id}/fork`, prompt ? { prompt } : {}),
};

export function wsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const token = getToken();
  return `${proto}//${location.host}${BASE}/ws${token ? `?t=${encodeURIComponent(token)}` : ""}`;
}
