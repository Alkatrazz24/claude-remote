import type { Machine, Session } from "./types";

/** Un environnement : le nœud de contact ou un serveur, avec les nœuds qu'il pilote. */
export interface Environnement {
  machine: Machine;
  membres: Machine[];
  alertes: number; // machines où Claude Code n'est pas connecté au dernier test
}

const CLE = "claude-remote.env";

const estEnv = (m: Machine) => m.role === "contact" || m.kind === "serveur";

/** Le nœud de contact d'abord, puis les serveurs dans l'ordre. */
export function environnements(machines: Machine[]): Environnement[] {
  const contact = machines.find((m) => m.role === "contact");
  return machines.filter(estEnv).map((machine) => {
    const membres = [
      machine,
      ...machines.filter((n) => !estEnv(n) && (n.parent_id ? n.parent_id === machine.id : machine === contact)),
    ];
    return { machine, membres, alertes: membres.filter((n) => n.claude_connecte === false).length };
  });
}

/** L'environnement d'une machine : elle-même si c'en est un, sinon son serveur (ou le nœud de contact). */
export function envDe(machines: Machine[], id: string): string | undefined {
  const m = machines.find((x) => x.id === id);
  if (!m) return undefined;
  if (estEnv(m)) return m.id;
  return m.parent_id ?? machines.find((x) => x.role === "contact")?.id;
}

/** L'environnement courant : celui de l'écran ouvert, sinon le dernier choisi, sinon le premier. */
export function envCourant(route: string, machines: Machine[], sessions: Record<string, Session>): string | undefined {
  const [ecran, id = ""] = route.split("/");
  let env: string | undefined;
  if (ecran === "env" || ecran === "terminal") env = envDe(machines, id);
  else if (ecran === "session") {
    const s = sessions[id];
    if (s) env = envDe(machines, s.machine_id);
  }
  const envs = environnements(machines);
  if (env) {
    try {
      localStorage.setItem(CLE, env);
    } catch {
      /* stockage indisponible : on garde le choix pour cette page */
    }
    return env;
  }
  let retenu: string | null = null;
  try {
    retenu = localStorage.getItem(CLE);
  } catch {
    /* idem */
  }
  return envs.find((e) => e.machine.id === retenu)?.machine.id ?? envs[0]?.machine.id;
}
