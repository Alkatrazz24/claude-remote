import { useCallback, useEffect, useReducer, useRef } from "react";
import { api, wsUrl } from "./api";
import { hasGap, initialState, reducer } from "./state";
import type { LiveMessage } from "./types";

/** Charge machines et sessions, puis suit tout en direct par le WebSocket (reconnexion automatique). */
export function useLive(enabled: boolean, onUnauthorized: () => void) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const opened = useRef(new Set<string>());

  const loadEvents = useCallback(async (sessionId: string) => {
    opened.current.add(sessionId);
    dispatch({ type: "events", sessionId, events: await api.events(sessionId) });
  }, []);

  // Supervision : absente si le serveur n'a pas d'accès SSH (503) ; l'interface reste utilisable sans.
  const loadSupervision = useCallback(async () => {
    const [etats, alertes, journal] = await Promise.all([
      api.etats().catch(() => undefined),
      api.alertes().catch(() => undefined),
      api.journal().catch(() => undefined),
    ]);
    dispatch({ type: "supervision", etats, alertes, journal });
  }, []);

  // Les alertes découlent des états : relues au plus une fois par seconde quand un état change.
  const alertesTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshAlertes = useCallback(() => {
    if (alertesTimer.current) return;
    alertesTimer.current = setTimeout(() => {
      alertesTimer.current = undefined;
      api
        .alertes()
        .then((alertes) => dispatch({ type: "supervision", alertes }))
        .catch(() => undefined);
    }, 1000);
  }, []);

  const reload = useCallback(async () => {
    const [machines, sessions, pending] = await Promise.all([api.machines(), api.sessions(), api.approvals(true)]);
    dispatch({ type: "loaded", machines, sessions, pending });
    await Promise.all([...opened.current].map((id) => loadEvents(id)).concat(loadSupervision()));
  }, [loadEvents, loadSupervision]);

  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let delay = 500;

    const connect = () => {
      dispatch({ type: "live", live: "connecting" });
      ws = new WebSocket(wsUrl());
      ws.onopen = () => {
        delay = 500;
        dispatch({ type: "live", live: "open" });
        reload().catch((e: { status?: number }) => {
          if (e.status === 401) onUnauthorized();
        });
      };
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as LiveMessage;
        if (msg.type === "session") dispatch({ type: "session", session: msg.session });
        else if (msg.type === "sessions_deleted") dispatch({ type: "deleted", ids: msg.ids });
        else if (msg.type === "etat") {
          dispatch({ type: "etat", etat: msg.etat });
          refreshAlertes();
        } else if (msg.type === "journal") dispatch({ type: "journal", entree: msg.entree });
        else dispatch({ type: "event", event: msg.event });
      };
      ws.onclose = (ev) => {
        dispatch({ type: "live", live: "closed" });
        if (ev.code === 4401) {
          onUnauthorized();
          return;
        }
        if (!stopped) {
          retry = setTimeout(connect, delay);
          delay = Math.min(delay * 2, 8000);
        }
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [enabled, reload, onUnauthorized, refreshAlertes]);

  // Un message WebSocket perdu laisse un trou dans les numéros : on recharge cette session.
  useEffect(() => {
    for (const [sid, list] of Object.entries(state.events)) {
      if (hasGap(list)) void loadEvents(sid);
    }
  }, [state.events, loadEvents]);

  return { state, dispatch, loadEvents, refreshAlertes };
}
