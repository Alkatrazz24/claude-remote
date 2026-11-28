import { environnements } from "../environnements";
import { machineColor, machineType } from "../labels";
import { ACTIVE, type Machine, type Session } from "../types";

/** « Vue d'ensemble » : une carte par environnement, ses machines, ses sessions et l'état de Claude Code. */
export function EnsembleView({ machines, sessions }: { machines: Machine[]; sessions: Session[] }) {
  const envs = environnements(machines);
  return (
    <>
      <div className="vhead">
        <div>
          <h1>Vue d'ensemble</h1>
          <p>Chaque environnement pilote ses machines. Ouvre-en un pour voir ses services, ses skills et ses sessions.</p>
        </div>
        <a className="btn primary" href="#/machines/ajout">
          Ajouter une machine
        </a>
      </div>
      <div className="grid-srv stag">
        {envs.map(({ machine: m, membres, alertes }, i) => {
          const actives = sessions.filter((s) => membres.some((n) => n.id === s.machine_id) && ACTIVE.has(s.status)).length;
          return (
            <a
              key={m.id}
              href={`#/env/${m.id}`}
              className="card srv"
              style={{ ["--c" as string]: machineColor(machines, m.id), ["--i" as string]: i, color: "inherit", textDecoration: "none" }}
            >
              <div className="top">
                <span className="sdot live" style={{ ["--c" as string]: machineColor(machines, m.id) }} />
                <h2>{m.name}</h2>
                {alertes > 0 ? <span className="pill p-crit">{alertes} alerte{alertes > 1 ? "s" : ""}</span> : <span className="pill p-ok">ok</span>}
              </div>
              <div className="meta">
                <span>Type</span>
                <span>{machineType(m)}</span>
                <span>Accès</span>
                <span className="mono">{m.ssh_target ?? "local"}</span>
                <span>Machines</span>
                <span>{membres.length}</span>
                <span>Sessions actives</span>
                <span>{actives}</span>
                <span>Claude Code</span>
                <span>
                  {!m.claude_code_version
                    ? "non vu"
                    : `${m.claude_code_version}${m.claude_connecte ? " · connecté" : m.claude_connecte === false ? " · pas connecté" : ""}`}
                </span>
              </div>
              {membres.length > 1 && (
                <div className="nodes">
                  {membres.slice(1).map((n) => (
                    <span key={n.id} className="node-chip">
                      <span className="sdot" style={{ ["--c" as string]: n.claude_connecte ? "var(--ok)" : "var(--idle)", width: 7, height: 7 }} />
                      {n.name}
                    </span>
                  ))}
                </div>
              )}
            </a>
          );
        })}
        <a className="card srv add" href="#/machines/ajout" style={{ color: "var(--muted)", textDecoration: "none" }}>
          <span className="plus">+</span>
          Ajouter un serveur
        </a>
      </div>
    </>
  );
}
