import { useState, type FormEvent } from "react";
import { api } from "../api";
import { machineColor, machineType } from "../labels";
import { ACTIVE, type Machine, type MachineCheck, type MachineKind, type Session } from "../types";
import { MachineTag } from "./bits";

interface Props {
  machines: Machine[];
  sessions: Session[];
  onChanged: (machines: Machine[]) => void;
}

type Note = { ok: boolean; text: string };

/** Ordre d'affichage : le nœud de contact, puis chaque serveur suivi de ses nœuds, puis les autres relais. */
export function machineOrder(machines: Machine[]): { machine: Machine; depth: number }[] {
  const out: { machine: Machine; depth: number }[] = [];
  const seen = new Set<string>();
  const push = (m: Machine, depth: number) => {
    out.push({ machine: m, depth });
    seen.add(m.id);
  };
  machines.filter((m) => m.role === "contact").forEach((m) => push(m, 0));
  for (const s of machines.filter((m) => m.kind === "serveur")) {
    push(s, 0);
    machines.filter((m) => m.parent_id === s.id).forEach((n) => push(n, 1));
  }
  machines.filter((m) => !seen.has(m.id)).forEach((m) => push(m, 0));
  return out;
}

function describe(r: MachineCheck): Note {
  if (!r.ok) return { ok: false, text: r.erreur ?? "injoignable" };
  const parts = ["joignable", r.claude_remote ?? "claude-remote absent", r.claude_code ? `Claude Code ${r.claude_code}` : "Claude Code absent"];
  return { ok: true, text: parts.join(" · ") };
}

export function MachinesView({ machines, sessions, onChanged }: Props) {
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<MachineKind>("serveur");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [parent, setParent] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [password, setPassword] = useState("");

  const serveurs = machines.filter((m) => m.kind === "serveur");
  const note = (id: string, n: Note) => setNotes((x) => ({ ...x, [id]: n }));
  const reload = async () => onChanged(await api.machines());

  async function run(id: string, action: () => Promise<Note>) {
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      note(id, await action());
    } catch (e) {
      note(id, { ok: false, text: (e as Error).message });
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const id = name.trim().toLowerCase();
    if (!id || !target.trim()) return setFormError("Indique un nom et l'accès SSH (utilisateur@hôte).");
    if (kind === "noeud" && !parent) return setFormError("Choisis le serveur de ce nœud.");
    try {
      await api.addMachine({ id, name: id, kind, ssh_target: target.trim(), parent_id: kind === "noeud" ? parent : null });
      setFormError(null);
      setName("");
      setTarget("");
      setAdding(false);
      await reload();
      setKeyFor(id); // étape suivante : poser la clé
    } catch (err) {
      setFormError((err as Error).message);
    }
  }

  async function installKey(id: string) {
    const pw = password;
    setPassword("");
    await run(id, async () => {
      await api.installKey(id, pw);
      setKeyFor(null);
      const r = await api.testMachine(id); // la clé posée, on vérifie aussitôt
      await reload();
      return r.ok ? { ok: true, text: `clé posée · ${describe(r).text}` } : { ok: false, text: `clé posée, mais ${describe(r).text}` };
    });
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Machines</h1>
          <p>Tes serveurs et leurs nœuds. Pose la clé SSH une fois, puis ouvre des sessions dessus.</p>
        </div>
        <button className="btn primary" type="button" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
          {adding ? "Fermer" : "Ajouter une machine"}
        </button>
      </div>
      <div className="pad">
        {adding && (
          <form className="addm" onSubmit={(e) => void add(e)} aria-label="Ajouter une machine">
            <fieldset className="seg">
              <legend>Type</legend>
              <label>
                <input type="radio" name="kind" checked={kind === "serveur"} onChange={() => setKind("serveur")} /> Serveur
              </label>
              <label>
                <input type="radio" name="kind" checked={kind === "noeud"} onChange={() => setKind("noeud")} /> Nœud
              </label>
            </fieldset>
            <label>
              Nom
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="s01" pattern="[a-zA-Z0-9][a-zA-Z0-9-]*" />
            </label>
            <label>
              Accès SSH
              <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="root@10.0.0.1" className="mono" />
            </label>
            {kind === "noeud" && (
              <label>
                Serveur
                <select value={parent} onChange={(e) => setParent(e.target.value)}>
                  <option value="">Choisir…</option>
                  {serveurs.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="note">
              {kind === "serveur"
                ? "Un serveur porte la configuration de son cluster et sert de passage vers ses nœuds."
                : "Un nœud se joint en passant par son serveur : pose d'abord la clé sur le serveur."}
            </p>
            {formError && <p className="formerr">{formError}</p>}
            <button className="btn primary" type="submit">
              Ajouter
            </button>
          </form>
        )}

        <div className="tbl">
          <table>
            <thead>
              <tr>
                <th>Machine</th>
                <th>Type</th>
                <th>Accès</th>
                <th>Claude Code</th>
                <th>Sessions</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {machineOrder(machines).map(({ machine: m, depth }) => {
                const all = sessions.filter((s) => s.machine_id === m.id);
                const active = all.filter((s) => ACTIVE.has(s.status)).length;
                const relay = m.role === "relay";
                const n = notes[m.id];
                return [
                  <tr key={m.id} className={depth ? "child" : undefined}>
                    <td style={{ paddingLeft: 12 + depth * 18 }}>
                      {depth > 0 && <span className="branch" aria-hidden="true">└</span>}
                      <MachineTag name={m.name} color={machineColor(machines, m.id)} />
                      {n && <div className={n.ok ? "mnote ok" : "mnote err"} role="status">{n.text}</div>}
                    </td>
                    <td>{machineType(m)}</td>
                    <td className="mono">
                      {m.ssh_target ?? "local"}
                      {m.parent_id && <span className="note"> via {m.parent_id}</span>}
                      {!m.parent_id && m.ssh_via && <span className="note"> via {m.ssh_via}</span>}
                    </td>
                    <td className="mono">{m.claude_code_version ?? "—"}</td>
                    <td className="nowrap">
                      {all.length} ({active} active{active > 1 ? "s" : ""})
                    </td>
                    <td>
                      <div className="acts">
                      {relay && (
                        <>
                          <button className="btn small" type="button" disabled={busy[m.id]} onClick={() => void run(m.id, async () => {
                            const r = await api.testMachine(m.id);
                            await reload();
                            return describe(r);
                          })}>
                            {busy[m.id] ? "…" : "Tester"}
                          </button>
                          <button className="btn small" type="button" onClick={() => setKeyFor(keyFor === m.id ? null : m.id)}>
                            Poser la clé
                          </button>
                          <a className="btn small" href={`#/terminal/${m.id}`} aria-label={`Terminal de ${m.name}`}>
                            Terminal
                          </a>
                          {!m.claude_code_version && (
                            <>
                              <a className="btn small" href={`#/terminal/${m.id}/installer`} aria-label={`Installer claude-remote sur ${m.name}`}>
                                Installer
                              </a>
                              <a
                                className="btn small"
                                href={`#/terminal/${m.id}/installer-conteneur`}
                                aria-label={`Installer claude-remote en conteneur sur ${m.name}`}
                                title="Dans l'image claude-remote (Podman ou Docker) : Claude n'y voit que le conteneur"
                              >
                                En conteneur
                              </a>
                            </>
                          )}
                        </>
                      )}
                      <a className="btn small" href="#/nouvelle">
                        Nouvelle session
                      </a>
                      {relay && all.length === 0 && (
                        <button className="btn small ghost" type="button" aria-label={`Retirer ${m.name}`} onClick={() => void run(m.id, async () => {
                          await api.deleteMachine(m.id);
                          await reload();
                          return { ok: true, text: "retirée" };
                        })}>
                          Retirer
                        </button>
                      )}
                      </div>
                    </td>
                  </tr>,
                  keyFor === m.id && relay && (
                    <tr key={`${m.id}-cle`} className="keyrow">
                      <td colSpan={6}>
                        <form
                          className="keyform"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void installKey(m.id);
                          }}
                        >
                          <label htmlFor={`pw-${m.id}`}>
                            Mot de passe SSH de <b>{m.ssh_target}</b>
                          </label>
                          <input id={`pw-${m.id}`} type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
                          <button className="btn primary small" type="submit" disabled={!password || busy[m.id]}>
                            Poser la clé
                          </button>
                          <span className="note">Il sert une seule fois, pour ajouter la clé de l'app : il n'est jamais gardé.</span>
                        </form>
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
        <p className="note">
          Le nœud de contact joint chaque serveur par SSH, avec sa propre clé, et chaque nœud en passant par son serveur.
          Aucun port n'est ouvert sur les machines. Chacune garde son garde-fou ; ses demandes d'accord arrivent ici.
        </p>
      </div>
    </>
  );
}
