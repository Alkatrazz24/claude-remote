import { BASE } from "../api";
import { machineColor } from "../labels";
import type { Live } from "../state";
import { treeOrder } from "../tree";
import { Icone } from "./Icone";
import { ThemeToggle } from "./ThemeToggle";
import type { Alerte, EtatMachine, Machine, Session } from "../types";
import { COULEUR_SANTE, pire, sante } from "../sante";

interface Props {
  route: string;
  sessions: Session[];
  machines: Machine[];
  live: Live;
  fresh: string | null;
  waiting: Set<string>; // sessions dont une proposition attend ta réponse
  etats: Record<string, EtatMachine>;
  alertes: Alerte[];
}

export function Sidebar({ route, sessions, machines, live, fresh, waiting, etats, alertes }: Props) {
  const actives = alertes.filter((a) => !a.sourdine_jusqu_a);
  const crit = actives.some((a) => a.gravite === "crit");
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
        <Icone nom="plus" />
        Nouvelle session
      </a>
      <nav className="nav" aria-label="Console">
        <a href="#/ensemble" {...current("ensemble")}>
          <Icone nom="ensemble" />
          <span className="t">Vue d'ensemble</span>
        </a>
        <a href="#/alertes" {...current("alertes")}>
          <Icone nom="alertes" />
          <span className="t">Alertes</span>
          {actives.length > 0 && (
            <span className={`count ${crit ? "crit" : "warn"}`} title={`${actives.length} alertes actives`}>
              {actives.length}
            </span>
          )}
        </a>
        <a href="#/journal" {...current("journal")}>
          <Icone nom="journal" />
          <span className="t">Journal des actions</span>
        </a>
      </nav>
      {serveurs.length > 0 && (
        <div>
          <div className="sec-t">Environnements</div>
          <nav className="nav envs" aria-label="Environnements">
            {serveurs.map((m) => {
              const noeuds = machines.filter((n) => n.parent_id === m.id);
              const ici = route.startsWith("env/") && route.split("/")[1] === m.id;
              const etat = pire([m, ...noeuds].map((x) => sante(x.id, etats, alertes)));
              return (
                <div key={m.id}>
                  <a href={`#/env/${m.id}`} {...(ici ? { "aria-current": true as const } : {})}>
                    <span className="mdot" style={{ background: machineColor(machines, m.id) }} />
                    <span className="t">{m.name}</span>
                    <small>{noeuds.length} nœuds</small>
                    <span className="sdot" style={{ background: COULEUR_SANTE[etat] }} title={`état : ${etat}`} />
                  </a>
                  {noeuds.length > 0 && (
                    <div className="tree-l">
                      {noeuds.map((n) => (
                        <a key={n.id} href={`#/machine/${n.id}`} className="noeud" {...current(`machine/${n.id}`)}>
                          <span className="sdot" style={{ background: COULEUR_SANTE[sante(n.id, etats, alertes)] }} />
                          <span className="t">{n.name}</span>
                          {etats[n.id]?.systeme && etats[n.id]?.joignable && (
                            <small className="mono">{Math.round(etats[n.id]?.systeme?.cpu ?? 0)} %</small>
                          )}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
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
            <Icone nom="app" />
            <span className="t">Claude Remote</span>
          </a>
          <a href="#/arbre" {...current("arbre")}>
            <Icone nom="arbre" />
            <span className="t">Arbre des sessions</span>
          </a>
          <a href="#/machines" {...current("machines")}>
            <Icone nom="machines" />
            <span className="t">Machines</span>
            <small>{machines.length}</small>
          </a>
          <a href="#/catalogue" {...(route.startsWith("catalogue") ? { "aria-current": true as const } : {})}>
            <Icone nom="catalogue" />
            <span className="t">Plugins et skills</span>
          </a>
        </nav>
      </div>
      <div>
        <div className="sec-t">Paramètres</div>
        <nav className="nav" aria-label="Paramètres">
          <a href="#/parametres/securite" {...(route.startsWith("parametres/securite") ? { "aria-current": true as const } : {})}>
            <Icone nom="securite" />
            <span className="t">Sécurité</span>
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
