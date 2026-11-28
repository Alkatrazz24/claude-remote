import { BASE } from "../api";
import { environnements } from "../environnements";
import { machineColor } from "../labels";
import type { Live } from "../state";
import type { Machine, Session } from "../types";
import { Ic, type Icone } from "./Icones";

interface Props {
  route: string;
  env: string | undefined; // environnement courant
  sessions: Session[];
  machines: Machine[];
  live: Live;
  waiting: Set<string>; // sessions dont une proposition attend ta réponse
}

/** Barre latérale de la maquette : les environnements, ce qu'on fait dans l'environnement choisi, et ce qui vaut partout. */
export function Sidebar({ route, env, sessions, machines, live, waiting }: Props) {
  const envs = environnements(machines);
  const courant = envs.find((e) => e.machine.id === env);
  const attente = sessions.filter((s) => s.status === "waiting_approval" || waiting.has(s.id)).length;
  const ecran = route.split("/")[0];

  const lien = (href: string, icone: Icone, texte: string, actif: boolean, badge?: number) => (
    <a href={href} {...(actif ? { "aria-current": "page" as const } : {})}>
      <Ic n={icone} />
      <span className="t">{texte}</span>
      {!!badge && <span className="badge">{badge}</span>}
    </a>
  );

  return (
    <aside>
      <div className="brand">
        <i>&gt;</i>claude-remote
        {BASE && <span className="mono muted"> · {BASE.slice(3)}</span>}
      </div>
      {BASE && (
        <a className="env add" href="/">
          ← Tous les serveurs
        </a>
      )}
      <div>
        <div className="sec-t">Environnements</div>
        <nav className="envs" aria-label="Environnements">
          {envs.map(({ machine: m, membres, alertes }) => (
            <a
              key={m.id}
              href={`#/env/${m.id}`}
              className={`env${m.id === env ? " on" : ""}`}
              style={{ ["--c" as string]: machineColor(machines, m.id) }}
              {...(m.id === env && ecran === "env" ? { "aria-current": "page" as const } : {})}
            >
              <span className="sdot" />
              <span className="nm">
                {m.name}
                <small>
                  {m.role === "contact" ? "nœud de contact" : `${membres.length} machine${membres.length > 1 ? "s" : ""}`}
                  {alertes > 0 && ` · ${alertes} alerte${alertes > 1 ? "s" : ""}`}
                </small>
              </span>
              {alertes > 0 && <span className="pill p-crit">{alertes}</span>}
            </a>
          ))}
          <a className="env add" href="#/machines/ajout">
            + Ajouter un serveur
          </a>
        </nav>
      </div>
      <nav className="nav" aria-label="Menu">
        {courant && (
          <>
            <div className="sec-t">Dans {courant.machine.name}</div>
            {lien(`#/env/${courant.machine.id}`, "environnement", "Environnement", ecran === "env")}
            {lien("#/machines", "topologie", "Topologie", ecran === "machines")}
            {lien("#/arbre", "sessions", "Sessions", ecran === "arbre" || ecran === "session", attente)}
            {lien("#/nouvelle", "nouvelle", "Nouvelle session", ecran === "nouvelle")}
            {/* Le nœud de contact n'ouvre pas de shell libre : le terminal de secours vaut pour les serveurs. */}
            {courant.machine.role !== "contact" &&
              lien(`#/terminal/${courant.machine.id}`, "terminal", "Terminal de secours", ecran === "terminal")}
          </>
        )}
        <div className="sec-t">Partout</div>
        {lien("#/ensemble", "ensemble", "Vue d'ensemble", ecran === "ensemble")}
        {lien("#/catalogue", "catalogue", "Plugins et skills", ecran === "catalogue")}
        {lien("#/design", "design", "Système de design", ecran === "design")}
      </nav>
      <div className="me">
        <span className={`live${live === "open" ? "" : " off"}`}>
          <i />
          {live === "open" ? "En direct" : live === "connecting" ? "Connexion…" : "Reconnexion…"}
        </span>
        <br />
        Claude Code tourne avec ton abonnement, sur chaque machine.
      </div>
    </aside>
  );
}
