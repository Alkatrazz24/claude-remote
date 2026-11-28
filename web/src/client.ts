// Le mode client (`claude-remote client`, sur le poste) regroupe plusieurs serveurs. À la racine, il sert
// l'écran « Serveurs » ; chaque serveur s'ouvre ensuite sous /s/<serveur>/.
import { tokenKey } from "./api";
import { ACTIVE, type Machine, type Session } from "./types";

export type EtatServeur = "connexion" | "connecte" | "injoignable";

export interface ServeurInfo {
  id: string;
  cible: string;
  etat: EtatServeur;
  erreur: string | null;
  version?: string;
  auth?: boolean;
}

export interface Resume {
  machines: Machine[];
  sessions: number;
  actives: number;
}

/** La liste des serveurs, ou `null` quand l'interface n'est pas servie par le mode client. */
export async function fetchServeurs(): Promise<ServeurInfo[] | null> {
  try {
    const r = await fetch("/client/serveurs");
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
    const data: unknown = await r.json();
    return Array.isArray(data) ? (data as ServeurInfo[]) : null;
  } catch {
    return null;
  }
}

function tokenOf(id: string): string | null {
  try {
    return localStorage.getItem(tokenKey(id));
  } catch {
    return null;
  }
}

/** Machines et sessions d'un serveur connecté, avec le mot de passe retenu pour lui. `null` si le mot de
 * passe manque ou ne passe plus : il faut ouvrir le serveur pour le taper. */
export async function fetchResume(s: ServeurInfo): Promise<Resume | null> {
  if (s.etat !== "connecte") return null;
  const token = tokenOf(s.id);
  if (s.auth && !token) return null;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  try {
    const [m, se] = await Promise.all([
      fetch(`/s/${s.id}/api/machines`, { headers }),
      fetch(`/s/${s.id}/api/sessions`, { headers }),
    ]);
    if (!m.ok || !se.ok) return null;
    const machines = (await m.json()) as Machine[];
    const sessions = (await se.json()) as Session[];
    return { machines, sessions: sessions.length, actives: sessions.filter((x) => ACTIVE.has(x.status)).length };
  } catch {
    return null;
  }
}
