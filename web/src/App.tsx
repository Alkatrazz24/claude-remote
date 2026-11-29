import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, getToken, setToken } from "./api";
import { ToastProvider } from "./components/bits";
import { Login } from "./components/Login";
import { AppSession } from "./components/AppSession";
import { CatalogueView, type CatalogueTab } from "./components/CatalogueView";
import { EnvView, type EnvTab } from "./components/EnvView";
import { AValider, Palette, Taches, TopBar, useAccords } from "./components/Console";
import { AlertesView, Ensemble, JournalView } from "./components/Ensemble";
import { MachineView } from "./components/MachineView";
import { SecuriteView, type SecuriteTab } from "./components/SecuriteView";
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
  const { state, dispatch, loadEvents, refreshAlertes } = useLive(auth === "ok", onUnauthorized);
  const [accords, relireAccords] = useAccords(state.pending, auth === "ok" && state.ready);
  const [palette, setPalette] = useState(false);
  const [valider, setValider] = useState(false);

  // Ctrl K (ou ⌘ K) : la recherche ; D, hors d'un champ de saisie : les demandes à valider.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const saisie = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.key === "Escape") {
        setPalette(false);
        setValider(false);
      } else if (!saisie && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "d") setValider((v) => !v);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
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
  let screen = route === "cles" ? "parametres/securite/cles" : route; // l'ancienne adresse des clés SSH
  if (!/^(ensemble|alertes|journal|nouvelle|arbre|claude-remote|parametres\/securite(\/(diagnostic|cles))?|machines|catalogue(\/(banque|installe|agents))?|env\/[\w-]+(\/(tableau|taches|sessions|reseau|logiciels|services|graphe|machines|atelier))?|machine\/[\w-]+(\/journaux\/[^/]+|\/documentation)?|session\/[\w-]+|terminal\/[\w-]+(\/(installer(-conteneur)?|connexion|installer-claude))?)$/.test(screen)) {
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
    const [id = "", tab = "tableau"] = screen.slice(4).split("/");
    const serveur = state.machines.find((m) => m.id === id);
    body = serveur ? (
      <EnvView
        serveur={serveur}
        machines={state.machines}
        sessions={sessions}
        tab={tab as EnvTab}
        onCreated={onCreated}
        onDeleted={onDeleted}
        etats={state.etats}
        alertes={state.alertes}
        reducedMotion={reducedMotion}
      />
    ) : (
      <p className="empty">Serveur introuvable.</p>
    );
  } else if (screen.startsWith("machine/")) {
    const [id = "", sous = "", unite = ""] = screen.slice(8).split("/");
    const m = state.machines.find((x) => x.id === id);
    body = m ? (
      <MachineView
        key={id}
        machine={m}
        machines={state.machines}
        sessions={sessions}
        etat={state.etats[id]}
        etats={state.etats}
        alertes={state.alertes}
        journal={state.journal}
        unite={decodeURIComponent(unite)}
        onglet={sous === "documentation" ? "documentation" : "supervision"}
        onCreated={onCreated}
        onAlertes={refreshAlertes}
      />
    ) : (
      <p className="empty">Machine introuvable.</p>
    );
  } else if (screen.startsWith("catalogue"))
    body = <CatalogueView machines={state.machines} tab={(screen.split("/")[1] as CatalogueTab | undefined) ?? "installe"} onCreated={onCreated} />;
  else if (screen === "ensemble")
    body = (
      <Ensemble
        machines={state.machines}
        sessions={sessions}
        etats={state.etats}
        alertes={state.alertes}
        journal={state.journal}
        accords={accords}
        onCreated={onCreated}
        onAlertes={refreshAlertes}
        onValider={() => setValider(true)}
      />
    );
  else if (screen === "alertes")
    body = <AlertesView machines={state.machines} alertes={state.alertes} onCreated={onCreated} onAlertes={refreshAlertes} />;
  else if (screen === "journal") body = <JournalView journal={state.journal} machines={state.machines} />;
  else if (screen === "claude-remote") body = <AppSession sessions={sessions} onCreated={onCreated} />;
  else if (screen.startsWith("parametres/securite"))
    body = (
      <SecuriteView
        machines={state.machines}
        sessions={sessions}
        tab={(screen.split("/")[2] as SecuriteTab | undefined) ?? "diagnostic"}
        onCreated={onCreated}
      />
    );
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
        <Sidebar
          route={screen}
          sessions={sessions}
          machines={state.machines}
          live={state.live}
          fresh={fresh}
          waiting={waiting}
          etats={state.etats}
          alertes={state.alertes}
        />
        <main>
          <TopBar
            route={screen}
            machines={state.machines}
            sessions={sessions}
            aValider={accords.length}
            onPalette={() => setPalette(true)}
            onValider={() => setValider(true)}
          />
          <div className="screen" key={screen}>
            {body}
          </div>
          <Taches journal={state.journal} machines={state.machines} />
        </main>
      </div>
      {palette && <Palette machines={state.machines} sessions={sessions} onClose={() => setPalette(false)} />}
      {valider && (
        <AValider
          accords={accords}
          sessions={state.sessions}
          machines={state.machines}
          onDecided={relireAccords}
          onClose={() => setValider(false)}
        />
      )}
    </ToastProvider>
  );
}
