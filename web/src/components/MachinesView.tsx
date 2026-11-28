import { ROLE, machineColor } from "../labels";
import { ACTIVE, type Machine, type Session } from "../types";
import { MachineTag } from "./bits";

export function MachinesView({ machines, sessions }: { machines: Machine[]; sessions: Session[] }) {
  return (
    <>
      <div className="head">
        <div>
          <h1>Machines</h1>
          <p>Les machines où Claude Code est installé et peut recevoir des sessions</p>
        </div>
      </div>
      <div className="pad">
        <div className="tbl">
          <table>
            <thead>
              <tr>
                <th>Machine</th>
                <th>Rôle</th>
                <th>Accès</th>
                <th>Claude Code</th>
                <th>Sessions</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {machines.map((m) => {
                const all = sessions.filter((s) => s.machine_id === m.id);
                const active = all.filter((s) => ACTIVE.has(s.status)).length;
                return (
                  <tr key={m.id}>
                    <td>
                      <MachineTag name={m.name} color={machineColor(machines, m.id)} />
                    </td>
                    <td>
                      {ROLE[m.role]}
                      {m.role === "contact" ? " · orchestrateur" : " · piloté par SSH"}
                    </td>
                    <td className="mono">
                      {m.ssh_target ?? "local"}
                      {m.ssh_via && <span className="note"> via {m.ssh_via}</span>}
                    </td>
                    <td className="mono">{m.claude_code_version ?? "—"}</td>
                    <td>
                      {all.length} ({active} active{active > 1 ? "s" : ""})
                    </td>
                    <td>
                      <a className="btn small" href="#/nouvelle">
                        Nouvelle session
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="note">
          Les relais sont pilotés depuis le nœud de contact par SSH : aucun port n'est ouvert sur eux. Si
          le canal tombe, le tour s'arrête et le message suivant le rouvre. Les machines sans shell restent
          pilotées depuis le nœud de contact.
        </p>
        <div className="later">
          <b>Plus tard, pas dans cette version :</b> ajouter une machine depuis l'interface, tableau de bord, carte du
          cluster, alertes, stockage, sauvegardes, Kubernetes, services, documentation.
        </div>
      </div>
    </>
  );
}
