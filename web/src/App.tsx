import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, getToken, setToken } from "./api";
import { ToastProvider } from "./components/bits";
import { Login } from "./components/Login";
import { AppSession } from "./components/AppSession";
import { ClesView } from "./components/ClesView";
import { CatalogueView, type CatalogueTab } from "./components/CatalogueView";
import { EnvView, type EnvTab } from "./components/EnvView";
import { MachinesView } from "./components/MachinesView";
import { NewSession, openPrincipal } from "./components/NewSession";
import { SessionView } from "./components/SessionView";
import { Sidebar } from "./components/Sidebar";
import { TreeView } from "./components/TreeView";
import type { Session } from "./types";
import { installCommand } from "./labels";
import { useLive } from "./useLive";

// Le terminal (xterm) pèse lourd : chargé seulement quand on l'ouvre.
const TerminalView = lazy(() => import("./components/TerminalView").then((m) => ({ default: m.TerminalView })));

function useHash(): string {
  const [hash, setHash] = useState(() => location.hash.replace(/^#\/?/, ""));
  useEffect(() => {
    const on = () => setHash(location.hash.replace(/^#\/?/, ""));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

type Auth = "checking" | "needed" | "failed" | "ok";

export function App() {
  const [auth, setAuth] = useState<Auth>("checking");
  const route = useHash();
  const [fresh, setFresh] = useState<string | null>(null);

  useEffect(() => {
    api
      .health()
      .then((h) => setAuth(!h.auth || getToken() ? "ok" : "needed"))
      .catch(() => setAuth("ok")); // serveur injoignable : l'écran principal affichera la reconnexion
  }, []);

  const onUnauthorized = useCallback(() => {
    setToken(null);
    setAuth("failed");
  }, []);
  const { state, dispatch, loadEvents } = useLive(auth === "ok", onUnauthorized);
  const sessions = useMemo(() => Object.values(state.sessions), [state.sessions]);
  const waiting = useMemo(() => new Set(Object.values(state.pending)), [state.pending]);

  const onCreated = useCallback(
    (s: Session) => {
      dispatch({ type: "session", session: s, ifMissing: true });
      setFresh(s.id);
      setTimeout(() => setFresh(null), 1600);
      location.hash = `#/session/${s.id}`;
    },
    [dispatch],
  );

  const onDeleted = useCallback(
    (ids: string[]) => {
      dispatch({ type: "deleted", ids });
      if (ids.some((id) => location.hash === `#/session/${id}`)) location.hash = "#/arbre";
    },
    [dispatch],
  );

  if (auth === "checking") return null;
  if (auth !== "ok") return <Login failed={auth === "failed"} onDone={() => setAuth("ok")} />;

  // Écran par défaut : la session principale ouverte, sinon le formulaire de démarrage.
  let screen = route;
  if (!/^(nouvelle|arbre|claude-remote|cles|machines|catalogue(\/(banque|installe|agents))?|env\/[\w-]+(\/(services|machines|atelier))?|session\/[\w-]+|terminal\/[\w-]+(\/(installer(-conteneur)?|connexion|installer-claude))?)$/.test(screen)) {
    const p = openPrincipal(sessions);
    screen = p ? `session/${p.id}` : "nouvelle";
  }
  const sessionId = screen.startsWith("session/") ? screen.slice(8) : null;
  const session = sessionId ? state.sessions[sessionId] : undefined;

  let body: ReactNode;
  if (!state.ready) body = <p className="empty">Connexion au serveur…</p>;
  else if (sessionId && session)
    body = (
      <SessionView
        session={session}
        sessions={sessions}
        machines={state.machines}
        events={state.events[session.id]}
        parentEvents={session.kind === "fork" && session.parent_id ? state.events[session.parent_id] : undefined}
        loadEvents={loadEvents}
        onCreated={onCreated}
        onDeleted={onDeleted}
      />
    );
  else if (sessionId) body = <p className="empty">Session introuvable.</p>;
  else if (screen.startsWith("env/")) {
    const [id = "", tab = "services"] = screen.slice(4).split("/");
    const serveur = state.machines.find((m) => m.id === id);
    body = serveur ? (
      <EnvView serveur={serveur} machines={state.machines} sessions={sessions} tab={tab as EnvTab} onCreated={onCreated} />
    ) : (
      <p className="empty">Serveur introuvable.</p>
    );
  } else if (screen.startsWith("catalogue"))
    body = <CatalogueView machines={state.machines} tab={(screen.split("/")[1] as CatalogueTab | undefined) ?? "installe"} onCreated={onCreated} />;
  else if (screen === "claude-remote") body = <AppSession sessions={sessions} onCreated={onCreated} />;
  else if (screen === "cles") body = <ClesView machines={state.machines} />;
  else if (screen === "arbre")
    body = <TreeView sessions={sessions} machines={state.machines} onCreated={onCreated} onDeleted={onDeleted} reducedMotion={reducedMotion} />;
  else if (screen.startsWith("terminal/")) {
    const [id = "", then] = screen.slice(9).split("/");
    body = (
      <Suspense fallback={<p className="empty">Ouverture du terminal…</p>}>
        <TerminalView
          machineId={id}
          machine={state.machines.find((m) => m.id === id)}
          command={then?.startsWith("installer") && then !== "installer-claude" ? installCommand(then === "installer-conteneur") : undefined}
          action={then === "connexion" || then === "installer-claude" ? then : undefined}
          onChanged={(machines) => dispatch({ type: "machines", machines })}
        />
      </Suspense>
    );
  } else if (screen === "machines")
    body = (
      <MachinesView
        machines={state.machines}
        sessions={sessions}
        onChanged={(machines) => dispatch({ type: "machines", machines })}
      />
    );
  else body = <NewSession machines={state.machines} sessions={sessions} onCreated={onCreated} reducedMotion={reducedMotion} />;

  return (
    <ToastProvider>
      <div className="app">
        <Sidebar route={screen} sessions={sessions} machines={state.machines} live={state.live} fresh={fresh} waiting={waiting} />
        <main>
          <div className="screen" key={screen}>
            {body}
          </div>
        </main>
      </div>
    </ToastProvider>
  );
}
