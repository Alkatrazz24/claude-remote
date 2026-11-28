import { BASE } from "../api";
import { machineColor } from "../labels";
import type { Live } from "../state";
import { treeOrder } from "../tree";
import { ThemeToggle } from "./ThemeToggle";
import type { Machine, Session } from "../types";

interface Props {
  route: string;
  sessions: Session[];
  machines: Machine[];
  live: Live;
  fresh: string | null;
  waiting: Set<string>; // sessions dont une proposition attend ta réponse
}

export function Sidebar({ route, sessions, machines, live, fresh, waiting }: Props) {
  const current = (r: string) => (route === r ? { "aria-current": true as const } : {});
  const serveurs = machines.filter((m) => m.kind === "serveur");
  return (
    <aside>
      <div className="brand">
        <i>&gt;</i>claude-remote
        {BASE && <span className="mono"> · {BASE.slice(3)}</span>}
      </div>
      {BASE && (
        <a className="back" href="/">
          ← Tous les serveurs
        </a>
      )}
      <a className="newsess" href="#/nouvelle" {...current("nouvelle")}>
        <span aria-hidden="true">+</span>Nouvelle session
      </a>
      {serveurs.length > 0 && (
        <div>
          <div className="sec-t">Environnements</div>
          <nav className="nav envs" aria-label="Environnements">
            {serveurs.map((m) => (
              <a key={m.id} href={`#/env/${m.id}`} {...(route.split("/")[1] === m.id && route.startsWith("env/") ? { "aria-current": true as const } : {})}>
                <span className="mdot" style={{ background: machineColor(machines, m.id) }} />
                <span className="t">{m.name}</span>
                <small>{machines.filter((n) => n.parent_id === m.id).length} nœuds</small>
              </a>
            ))}
          </nav>
        </div>
      )}
      <div>
        <div className="sec-t">Sessions</div>
        <nav className="nav" aria-label="Sessions">
          {sessions.length === 0 && <p className="note" style={{ padding: "0 8px" }}>Aucune session pour l'instant.</p>}
          {treeOrder(sessions).map(({ session: s, depth }) => (
            <a
              key={s.id}
              href={`#/session/${s.id}`}
              className={s.id === fresh ? "fresh" : undefined}
              style={{ paddingLeft: 8 + depth * 14 }}
              {...current(`session/${s.id}`)}
            >
              <span className="mdot" style={{ background: machineColor(machines, s.machine_id) }} />
              <span className="t">{s.title}</span>
              {(s.status === "waiting_approval" || waiting.has(s.id)) && (
                <span className="sdot pulse" style={{ background: "var(--warn)" }} title="attend ton accord" />
              )}
              {s.status === "running" && <span className="sdot pulse" style={{ background: "var(--run)" }} title="en cours" />}
              {s.status === "error" && <span className="sdot" style={{ background: "var(--crit)" }} title="en erreur" />}
            </a>
          ))}
        </nav>
      </div>
      <div>
        <div className="sec-t">Vues</div>
        <nav className="nav" aria-label="Vues">
          <a href="#/claude-remote" {...current("claude-remote")}>
            <span className="t">Claude Remote</span>
            <small>l'app</small>
          </a>
          <a href="#/arbre" {...current("arbre")}>
            <span className="t">Arbre des sessions</span>
          </a>
          <a href="#/machines" {...current("machines")}>
            <span className="t">Machines</span>
            <small>{machines.length}</small>
          </a>
          <a href="#/cles" {...current("cles")}>
            <span className="t">Clés SSH</span>
          </a>
          <a href="#/catalogue" {...(route.startsWith("catalogue") ? { "aria-current": true as const } : {})}>
            <span className="t">Plugins et skills</span>
          </a>
        </nav>
      </div>
      <div className="me">
        <span className={`live${live === "open" ? "" : " off"}`}>
          <i />
          {live === "open" ? "En direct" : live === "connecting" ? "Connexion…" : "Reconnexion…"}
        </span>
        Claude Code tourne avec ton abonnement, sur chaque machine.
        <ThemeToggle />
      </div>
    </aside>
  );
}
