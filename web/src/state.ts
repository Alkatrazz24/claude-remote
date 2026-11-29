import type { Alerte, Approval, EntreeJournal, EtatMachine, Machine, Session, SessionEvent } from "./types";

export type Live = "connecting" | "open" | "closed";

export interface State {
  ready: boolean;
  machines: Machine[];
  sessions: Record<string, Session>;
  events: Record<string, SessionEvent[]>; // seulement les sessions ouvertes au moins une fois
  live: Live;
  pending: Record<number, string>; // demandes d'accord sans réponse (lancement, outil) → session qui demande
  etats: Record<string, EtatMachine>; // dernier état relevé de chaque serveur et nœud
  alertes: Alerte[];
  journal: EntreeJournal[]; // actions lancées sur les machines, la plus récente d'abord
}

export type Action =
  | { type: "loaded"; machines: Machine[]; sessions: Session[]; pending?: Approval[] }
  | { type: "session"; session: Session; ifMissing?: boolean }
  | { type: "events"; sessionId: string; events: SessionEvent[] }
  | { type: "event"; event: SessionEvent }
  | { type: "live"; live: Live }
  | { type: "deleted"; ids: string[] }
  | { type: "machines"; machines: Machine[] }
  | { type: "supervision"; etats?: EtatMachine[]; alertes?: Alerte[]; journal?: EntreeJournal[] }
  | { type: "etat"; etat: EtatMachine }
  | { type: "journal"; entree: EntreeJournal };

export const initialState: State = {
  ready: false,
  machines: [],
  sessions: {},
  events: {},
  live: "connecting",
  pending: {},
  etats: {},
  alertes: [],
  journal: [],
};

/** Garde la version la plus récente de chaque action, la plus récente d'abord. */
export function mergeJournal(current: EntreeJournal[], entree: EntreeJournal): EntreeJournal[] {
  return [entree, ...current.filter((e) => e.id !== entree.id)].sort((a, b) => b.id - a.id).slice(0, 300);
}

function trackPending(pending: State["pending"], e: SessionEvent): State["pending"] {
  const id = Number(e.payload.approval_id);
  if (e.type === "launch_request" || e.type === "permission_request") return { ...pending, [id]: e.session_id };
  if ((e.type === "launch_decision" || e.type === "permission_decision") && id in pending) {
    const next = { ...pending };
    delete next[id];
    return next;
  }
  return pending;
}

/** Ajoute des événements sans doublon, dans l'ordre de leur numéro. */
export function mergeEvents(current: SessionEvent[], incoming: SessionEvent[]): SessionEvent[] {
  const bySeq = new Map(current.map((e) => [e.seq, e]));
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "loaded":
      return {
        ...state,
        ready: true,
        machines: action.machines,
        sessions: Object.fromEntries(action.sessions.map((s) => [s.id, s])),
        pending: action.pending ? Object.fromEntries(action.pending.map((a) => [a.id, a.session_id])) : state.pending,
      };
    case "machines":
      return { ...state, machines: action.machines };
    case "session":
      // Une réponse HTTP peut arriver après les mises à jour du WebSocket pour la même session :
      // `ifMissing` évite de remplacer un état plus récent par celui de la réponse.
      if (action.ifMissing && state.sessions[action.session.id]) return state;
      return { ...state, sessions: { ...state.sessions, [action.session.id]: action.session } };
    case "events":
      return {
        ...state,
        events: { ...state.events, [action.sessionId]: mergeEvents(state.events[action.sessionId] ?? [], action.events) },
      };
    case "event": {
      const sid = action.event.session_id;
      const pending = trackPending(state.pending, action.event);
      const current = state.events[sid];
      if (!current) return pending === state.pending ? state : { ...state, pending }; // chargée à l'ouverture
      return { ...state, pending, events: { ...state.events, [sid]: mergeEvents(current, [action.event]) } };
    }
    case "live":
      return { ...state, live: action.live };
    case "supervision":
      return {
        ...state,
        etats: action.etats ? Object.fromEntries(action.etats.map((e) => [e.machine_id, e])) : state.etats,
        alertes: action.alertes ?? state.alertes,
        journal: action.journal ?? state.journal,
      };
    case "etat":
      return { ...state, etats: { ...state.etats, [action.etat.machine_id]: action.etat } };
    case "journal":
      return { ...state, journal: mergeJournal(state.journal, action.entree) };
    case "deleted": {
      const gone = new Set(action.ids);
      const keep = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => !gone.has(k)));
      const pending = Object.fromEntries(Object.entries(state.pending).filter(([, sid]) => !gone.has(sid)));
      return { ...state, sessions: keep(state.sessions), events: keep(state.events), pending };
    }
  }
}

/** Des numéros manquent-ils (message WebSocket perdu) ? Il faut alors recharger. */
export function hasGap(events: SessionEvent[]): boolean {
  return events.some((e, i) => e.seq !== i + 1);
}
