import { KIND_SHORT, machineColor } from "../labels";
import type { Machine, Session } from "../types";

/** L'arbre compact du panneau latéral d'une session. */
export function MiniTree({ sessions, machines, current }: { sessions: Session[]; machines: Machine[]; current: string }) {
  const kids = (id: string | null) =>
    sessions.filter((s) => (s.parent_id ?? null) === id).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const node = (s: Session) => {
    const children = kids(s.id);
    return (
      <li key={s.id}>
        <a href={`#/session/${s.id}`} {...(s.id === current ? { "aria-current": true as const } : {})}>
          <span className="sdot" style={{ background: machineColor(machines, s.machine_id) }} />
          <span className="t">{s.title}</span>
          <span className="kind">{KIND_SHORT[s.kind]}</span>
        </a>
        {children.length > 0 && <ul>{children.map(node)}</ul>}
      </li>
    );
  };
  // On montre seulement l'arbre qui contient la session courante.
  const byId = new Map(sessions.map((s) => [s.id, s]));
  let root = byId.get(current);
  while (root?.parent_id && byId.has(root.parent_id)) root = byId.get(root.parent_id);
  return <ul className="mini">{root ? node(root) : null}</ul>;
}
