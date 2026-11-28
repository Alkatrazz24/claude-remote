import { useState, type FormEvent } from "react";
import { api, installerUrl } from "../api";
import { claudeState, machineColor, machineType } from "../labels";
import {
  ACTIVE,
  type Machine,
  type MachineCheck,
  type Session,
} from "../types";
import { AjoutMachine } from "./AjoutMachine";
import { MachineTag } from "./bits";

interface Props {
  machines: Machine[];
  sessions: Session[];
  onChanged: (machines: Machine[]) => void;
}

type Note = { ok: boolean; text: string };

/** Ordre d'affichage : le nœud de contact, puis chaque serveur suivi de ses nœuds, puis les autres relais. */
export function machineOrder(
  machines: Machine[],
): { machine: Machine; depth: number }[] {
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

export interface Groupe {
  id: string;
  titre: string;
  machines: { machine: Machine; depth: number }[];
}

/** Les machines par cluster : le poste, puis chaque serveur avec ses nœuds, puis les machines hors cluster. */
export function clusterGroups(machines: Machine[]): Groupe[] {
  const out: Groupe[] = [];
  let autres: Groupe | undefined;
  let courant: Groupe | undefined;
  for (const x of machineOrder(machines)) {
    const m = x.machine;
    if (m.role === "contact") {
      out.push({ id: m.id, titre: "Ton poste", machines: [x] });
      courant = undefined;
    } else if (m.kind === "serveur") {
      courant = { id: m.id, titre: `Cluster ${m.name}`, machines: [x] };
      out.push(courant);
    } else if (x.depth > 0 && courant) {
      courant.machines.push(x);
    } else {
      autres ??= { id: "hors-cluster", titre: "Hors cluster", machines: [] };
      autres.machines.push(x);
    }
  }
  return autres ? [...out, autres] : out;
}

const DOSSIER = "/opt/claude-remote";

/** « Se connecter » : Claude Code est là, mais pas connecté (ou on ne sait pas, ou avec une clé d'API). */
export function aConnecter(m: Machine, r?: MachineCheck): boolean {
  if (r?.ok)
    return (
      !!r.claude_code &&
      (r.claude_connecte !== true || r.claude_methode === "clé d'API")
    );
  return !!m.claude_code_version && m.claude_connecte !== true;
}

/** « Installer Claude Code » : le test dit qu'il manque, sur le nœud de contact ou là où claude-remote est déjà
 * installé (ailleurs, « Installer » pose claude-remote d'abord). */
export function aInstallerClaude(m: Machine, r?: MachineCheck): boolean {
  return (
    !!r?.ok && !r.claude_code && (m.role === "contact" || !!r.claude_remote)
  );
}

function describe(r: MachineCheck): Note {
  if (!r.ok) return { ok: false, text: r.erreur ?? "injoignable" };
  const claude = claudeState(r);
  const parts = [
    "joignable",
    r.claude_remote ?? "claude-remote absent",
    claude.text,
  ];
  return { ok: claude.ok, text: parts.join(" · ") };
}

/** La pastille de la colonne Claude Code : installé, connecté ou non, d'après le dernier test. */
function ClaudeCell({ m, check }: { m: Machine; check?: MachineCheck }) {
  const version = check?.ok ? check.claude_code : m.claude_code_version;
  const connecte = check?.ok ? check.claude_connecte : m.claude_connecte;
  if (!version)
    return <span className="note">{check?.ok ? "absent" : "—"}</span>;
  const etat =
    connecte === true && check?.claude_methode === "clé d'API"
      ? { cls: "err", text: "clé d'API" }
      : connecte === true
        ? { cls: "ok", text: "connecté" }
        : connecte === false
          ? { cls: "err", text: "pas connecté" }
          : { cls: "", text: "connexion ?" };
  return (
    <>
      <span className="mono">{version}</span>{" "}
      <span
        className={`mnote ${etat.cls}`}
        aria-label={`Claude Code ${etat.text}`}
      >
        {etat.text}
      </span>
    </>
  );
}

export function MachinesView({ machines, sessions, onChanged }: Props) {
  const [adding, setAdding] = useState(false);
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [conteneur, setConteneur] = useState(false);
  const [dossier, setDossier] = useState(DOSSIER);
  const [logs, setLogs] = useState<Record<string, string>>({});
  const [checks, setChecks] = useState<Record<string, MachineCheck>>({});

  const note = (id: string, n: Note) => setNotes((x) => ({ ...x, [id]: n }));
  const reload = async () => onChanged(await api.machines());

  /** Teste la machine (SSH, ou en local pour le nœud de contact) et retient le résultat pour ses boutons. */
  async function tester(id: string): Promise<MachineCheck> {
    const r = await api.testMachine(id);
    setChecks((c) => ({ ...c, [id]: r }));
    return r;
  }
  const testerUne = (id: string) =>
    run(id, async () => {
      const r = await tester(id);
      await reload();
      return describe(r);
    });
  const toutVerifier = () => Promise.all(machines.map((m) => testerUne(m.id)));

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

  async function installKey(id: string, parServeur = false) {
    const pw = parServeur ? undefined : password;
    setPassword("");
    await run(id, async () => {
      await api.installKey(id, pw);
      setKeyFor(null);
      const r = await tester(id); // la clé posée, on vérifie aussitôt
      await reload();
      return r.ok
        ? { ok: true, text: `clé posée · ${describe(r).text}` }
        : { ok: false, text: `clé posée, mais ${describe(r).text}` };
    });
  }

  const toggle = (ids: string[], on: boolean) =>
    setSelection((sel) => {
      const next = new Set(sel);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });
  const installing = Object.values(busy).some(Boolean);

  /** Installe claude-remote sur une machine en suivant sa sortie ; vérifie la connexion à la fin. */
  function installOne(id: string): Promise<void> {
    return run(
      id,
      () =>
        new Promise<Note>((resolve) => {
          setLogs((l) => ({ ...l, [id]: "" }));
          note(id, { ok: true, text: "installation en cours…" });
          const ws = new WebSocket(installerUrl(id, conteneur, dossier.trim()));
          ws.onmessage = (e) =>
            setLogs((l) => ({
              ...l,
              [id]: ((l[id] ?? "") + String(e.data)).slice(-6000),
            }));
          ws.onclose = (e) => {
            if (e.code !== 1000)
              return resolve({
                ok: false,
                text: e.reason || "connexion perdue pendant l'installation",
              });
            tester(id)
              .then(async (r) => {
                await reload();
                resolve(
                  r.ok
                    ? { ok: true, text: `installé · ${describe(r).text}` }
                    : { ok: false, text: `installé, mais ${describe(r).text}` },
                );
              })
              .catch(() => resolve({ ok: true, text: "installé" }));
          };
        }),
    );
  }

  async function installSelection(e: FormEvent) {
    e.preventDefault();
    const ids = [...selection];
    await Promise.all(ids.map((id) => installOne(id)));
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Machines</h1>
          <p>
            Tes serveurs et leurs nœuds. Pose la clé SSH une fois, connecte
            Claude Code, puis ouvre des sessions dessus.
          </p>
        </div>
        <div className="acts">
          <button
            className="btn"
            type="button"
            disabled={installing}
            onClick={() => void toutVerifier()}
          >
            Tout vérifier
          </button>
          <button
            className="btn primary"
            type="button"
            onClick={() => setAdding((a) => !a)}
            aria-expanded={adding}
          >
            {adding ? "Fermer" : "Ajouter une machine"}
          </button>
        </div>
      </div>
      <div className="pad">
        {adding && (
          <AjoutMachine
            machines={machines}
            onChanged={reload}
            onClose={() => setAdding(false)}
          />
        )}

        {selection.size > 0 && (
          <form
            className="addm bulk"
            onSubmit={(e) => void installSelection(e)}
            aria-label="Installation groupée"
          >
            <p>
              <b>
                {selection.size} machine{selection.size > 1 ? "s" : ""}{" "}
                sélectionnée{selection.size > 1 ? "s" : ""}
              </b>
            </p>
            <fieldset className="seg">
              <legend>Installer claude-remote</legend>
              <label>
                <input
                  type="radio"
                  name="ou"
                  checked={!conteneur}
                  onChange={() => setConteneur(false)}
                />{" "}
                Sur l'hôte
              </label>
              <label>
                <input
                  type="radio"
                  name="ou"
                  checked={conteneur}
                  onChange={() => setConteneur(true)}
                />{" "}
                En conteneur
              </label>
            </fieldset>
            <label>
              Répertoire
              <input
                value={conteneur ? "dans l'image" : dossier}
                disabled={conteneur}
                onChange={(e) => setDossier(e.target.value)}
                className="mono"
              />
            </label>
            <p className="note">
              Sans interaction : connexion en root, ou sudo sans mot de passe
              (sinon, bouton « Installer » de la machine, dans le terminal).
              Ensuite, une fois par machine : « Se connecter », pour Claude Code
              avec ton abonnement.
            </p>
            <div className="acts">
              <button
                className="btn primary"
                type="submit"
                disabled={installing}
              >
                {installing
                  ? "Installation…"
                  : `Installer sur ${selection.size}`}
              </button>
              <button
                className="btn ghost"
                type="button"
                onClick={() => setSelection(new Set())}
              >
                Tout désélectionner
              </button>
            </div>
          </form>
        )}

        {clusterGroups(machines).map((g) => {
          const relais = g.machines
            .filter((x) => x.machine.role === "relay")
            .map((x) => x.machine.id);
          const tous =
            relais.length > 0 && relais.every((id) => selection.has(id));
          return (
            <section className="cluster" key={g.id} aria-label={g.titre}>
              <div className="cluster-h">
                <h2>{g.titre}</h2>
                <span className="note">
                  {g.machines.length} machine{g.machines.length > 1 ? "s" : ""}
                </span>
                {relais.length > 0 && (
                  <label className="note">
                    <input
                      type="checkbox"
                      checked={tous}
                      onChange={() => toggle(relais, !tous)}
                      aria-label={`Tout sélectionner dans ${g.titre}`}
                    />{" "}
                    tout sélectionner
                  </label>
                )}
              </div>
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
                    {g.machines.map(({ machine: m, depth }) => {
                      const all = sessions.filter((s) => s.machine_id === m.id);
                      const active = all.filter((s) =>
                        ACTIVE.has(s.status),
                      ).length;
                      const relay = m.role === "relay";
                      const n = notes[m.id];
                      return [
                        <tr key={m.id} className={depth ? "child" : undefined}>
                          <td
                            className="mcell"
                            style={{ paddingLeft: 12 + depth * 18 }}
                          >
                            {relay && (
                              <input
                                type="checkbox"
                                className="pick"
                                aria-label={`Sélectionner ${m.name}`}
                                checked={selection.has(m.id)}
                                onChange={() =>
                                  toggle([m.id], !selection.has(m.id))
                                }
                              />
                            )}
                            {depth > 0 && (
                              <span className="branch" aria-hidden="true">
                                └
                              </span>
                            )}
                            <MachineTag
                              name={m.name}
                              color={machineColor(machines, m.id)}
                            />
                            {n && (
                              <div
                                className={n.ok ? "mnote ok" : "mnote err"}
                                role="status"
                              >
                                {n.text}
                              </div>
                            )}
                          </td>
                          <td>{machineType(m)}</td>
                          <td className="mono">
                            {m.ssh_target ?? "local"}
                            {m.parent_id && (
                              <span className="note"> via {m.parent_id}</span>
                            )}
                            {!m.parent_id && m.ssh_via && (
                              <span className="note"> via {m.ssh_via}</span>
                            )}
                          </td>
                          <td>
                            <ClaudeCell m={m} check={checks[m.id]} />
                          </td>
                          <td className="nowrap">
                            {all.length} ({active} active{active > 1 ? "s" : ""}
                            )
                          </td>
                          <td>
                            <div className="acts">
                              <button
                                className="btn small"
                                type="button"
                                disabled={busy[m.id]}
                                onClick={() => void testerUne(m.id)}
                                aria-label={`Tester ${m.name}`}
                              >
                                {busy[m.id] ? "…" : "Tester"}
                              </button>
                              {aConnecter(m, checks[m.id]) && (
                                <a
                                  className="btn small primary"
                                  href={`#/terminal/${m.id}/connexion`}
                                  aria-label={`Connecter Claude Code sur ${m.name}`}
                                >
                                  Se connecter
                                </a>
                              )}
                              {aInstallerClaude(m, checks[m.id]) && (
                                <a
                                  className="btn small"
                                  href={`#/terminal/${m.id}/installer-claude`}
                                  aria-label={`Installer Claude Code sur ${m.name}`}
                                >
                                  Installer Claude Code
                                </a>
                              )}
                              {relay && (
                                <>
                                  <button
                                    className="btn small"
                                    type="button"
                                    onClick={() =>
                                      setKeyFor(keyFor === m.id ? null : m.id)
                                    }
                                  >
                                    Poser la clé
                                  </button>
                                  <a
                                    className="btn small"
                                    href={`#/terminal/${m.id}`}
                                    aria-label={`Terminal de ${m.name}`}
                                  >
                                    Terminal
                                  </a>
                                  {!m.claude_code_version && (
                                    <>
                                      <a
                                        className="btn small"
                                        href={`#/terminal/${m.id}/installer`}
                                        aria-label={`Installer claude-remote sur ${m.name}`}
                                      >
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
                                <button
                                  className="btn small ghost"
                                  type="button"
                                  aria-label={`Retirer ${m.name}`}
                                  onClick={() =>
                                    void run(m.id, async () => {
                                      await api.deleteMachine(m.id);
                                      await reload();
                                      return { ok: true, text: "retirée" };
                                    })
                                  }
                                >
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
                                <input
                                  id={`pw-${m.id}`}
                                  type="password"
                                  autoComplete="off"
                                  value={password}
                                  onChange={(e) => setPassword(e.target.value)}
                                  autoFocus
                                />
                                <button
                                  className="btn primary small"
                                  type="submit"
                                  disabled={!password || busy[m.id]}
                                >
                                  Poser la clé
                                </button>
                                {m.parent_id && (
                                  <button
                                    className="btn small"
                                    type="button"
                                    disabled={busy[m.id]}
                                    onClick={() => void installKey(m.id, true)}
                                  >
                                    Sans mot de passe, par{" "}
                                    {machines.find((p) => p.id === m.parent_id)
                                      ?.name ?? m.parent_id}
                                  </button>
                                )}
                                <span className="note">
                                  Il sert une seule fois, pour ajouter la clé de
                                  l'app : il n'est jamais gardé.
                                </span>
                              </form>
                            </td>
                          </tr>
                        ),
                        logs[m.id] !== undefined && (
                          <tr key={`${m.id}-inst`} className="keyrow">
                            <td colSpan={6}>
                              <pre
                                className="log"
                                aria-label={`Installation sur ${m.name}`}
                              >
                                {logs[m.id] || "connexion…"}
                              </pre>
                            </td>
                          </tr>
                        ),
                      ];
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
        <p className="note">
          Le nœud de contact joint chaque serveur par SSH, avec sa propre clé,
          et chaque nœud en passant par son serveur. Aucun port n'est ouvert sur
          les machines. Chacune garde son garde-fou ; ses demandes d'accord
          arrivent ici.
        </p>
      </div>
    </>
  );
}
