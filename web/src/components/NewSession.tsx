import { useState } from "react";
import { api } from "../api";
import { EFFORTS, MODE, MODELES, machineColor, machineType } from "../labels";
import { ACTIVE, type Machine, type PermissionMode, type Reglages, type Session, type SessionKind } from "../types";


interface Props {
  machines: Machine[];
  sessions: Session[];
  onCreated: (s: Session) => void;
  reducedMotion?: boolean;
}

interface KindChoice {
  kind: SessionKind;
  title: string;
  help: string;
  disabled?: string; // raison si indisponible
}

/** Ce qu'on peut rattacher, selon qu'une session principale est ouverte ou non. */
export function kindChoices(principal: Session | undefined): KindChoice[] {
  if (!principal) {
    return [
      { kind: "principal", title: "Session principale", help: "l'orchestrateur : il reçoit tes demandes et répartit le travail" },
      { kind: "independent", title: "Session indépendante", help: "hors de l'arbre, rien n'est renvoyé" },
      { kind: "sub", title: "Sous-session", help: "contexte neuf", disabled: "il faut d'abord une session principale" },
      { kind: "fork", title: "Fork", help: "historique copié", disabled: "il faut d'abord une session principale" },
    ];
  }
  return [
    { kind: "sub", title: "Sous-session de la principale", help: "contexte neuf, l'orchestrateur la suit" },
    {
      kind: "fork",
      title: "Fork de la principale",
      help: "copie l'historique de la session principale",
      disabled: principal.sdk_session_id
        ? principal.status === "running"
          ? "la principale travaille, attends la fin de son tour"
          : undefined
        : "la principale n'a pas encore fini son premier tour",
    },
    { kind: "independent", title: "Session indépendante", help: "hors de l'arbre, rien n'est renvoyé" },
  ];
}

export function openPrincipal(sessions: Session[]): Session | undefined {
  return sessions.find((s) => s.kind === "principal" && (ACTIVE.has(s.status) || s.status === "paused"));
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function NewSession({ machines, sessions, onCreated, reducedMotion }: Props) {
  const principal = openPrincipal(sessions);
  const choices = kindChoices(principal);
  const contact = machines.find((m) => m.role === "contact") ?? machines[0];
  const [machineId, setMachineId] = useState(contact?.id ?? "");
  const [picked, setKind] = useState<SessionKind>(choices.find((c) => !c.disabled)!.kind);
  // Si l'arbre a changé entre-temps (principale ouverte ailleurs…), on retombe sur un choix possible.
  const kind = choices.some((c) => c.kind === picked && !c.disabled) ? picked : choices.find((c) => !c.disabled)!.kind;
  const [cwd, setCwd] = useState("~"); // le dossier personnel de la machine, sous Linux comme sous Windows
  const [mode, setMode] = useState<PermissionMode>("default");
  const [prompt, setPrompt] = useState("");
  const [onNode, setOnNode] = useState(false);
  const [reglages, setReglages] = useState<Reglages>({ model: null, effort: null, consignes: null, atelier: true });
  const regle = (r: Partial<Reglages>) => setReglages((x) => ({ ...x, ...r }));
  const [steps, setSteps] = useState<{ label: string; state: "" | "cur" | "ok" }[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isFork = kind === "fork";
  const effectiveMachine = isFork && principal ? principal.machine_id : machineId;
  const machine = machines.find((m) => m.id === effectiveMachine);
  // Un nœud se mène par défaut depuis son serveur, qui agit par SSH (le fork, lui, suit sa session d'origine).
  const serveur = !isFork && machine?.kind === "noeud" ? machines.find((m) => m.id === machine.parent_id) : undefined;
  const viaServeur = serveur !== undefined && !onNode;
  const active = (id: string) => sessions.filter((s) => s.machine_id === id && ACTIVE.has(s.status)).length;

  const [busy, setBusy] = useState(false);
  async function principale() {
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.principal({ reglages }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    if (!prompt.trim()) {
      setError("Écris le premier message de la session.");
      return;
    }
    setError(null);
    const labels = [
      viaServeur
        ? `Connexion à ${serveur.name}, qui mènera ${machine?.name} par SSH`
        : machine?.role === "relay"
          ? `Connexion à ${machine.name} depuis le nœud de contact`
          : `Ouverture d'une session sur ${machine?.name}`,
      "Démarrage de Claude Code avec ton compte",
      kind === "independent"
        ? "Session créée hors de l'arbre"
        : kind === "fork"
          ? "Copie de l'historique de la session principale"
          : kind === "principal"
            ? "Session principale créée"
            : "Rattachement à la session principale",
      "Envoi du premier message",
    ];
    // Sur l'écran par défaut, la session principale annoncée en direct ferait basculer l'écran en pleine
    // séquence de démarrage : on se fixe sur « Nouvelle session » jusqu'à ce que la session soit prête.
    if (location.hash.replace(/^#\/?/, "") !== "nouvelle") location.hash = "#/nouvelle";
    const delay = reducedMotion ? 60 : 380;
    setSteps(labels.map((label, i) => ({ label, state: i === 0 ? "cur" : "" })));
    const request = api.create({
      kind,
      machine_id: effectiveMachine,
      prompt: prompt.trim(),
      parent_id: kind === "sub" || kind === "fork" ? principal?.id : null,
      cwd,
      permission_mode: mode,
      ...(serveur && onNode ? { on_node: true } : {}),
      ...(isFork ? {} : { reglages }),
    });
    try {
      // La séquence avance à son rythme pendant que le serveur crée la session.
      for (let i = 1; i <= labels.length; i++) {
        await (i === labels.length ? Promise.all([request, wait(delay)]) : wait(delay));
        setSteps(labels.map((label, j) => ({ label, state: j < i ? "ok" : j === i ? "cur" : "" })));
      }
      onCreated(await request);
    } catch (e) {
      setSteps(null);
      setError((e as Error).message);
    }
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Nouvelle session</h1>
          <p>Choisis où elle tourne et à quoi elle se rattache</p>
        </div>
      </div>
      <div className="pad">
        {!principal && (
          <div className="later">
            <p>
              <b>Pas de session principale.</b> Elle reste ouverte sur le nœud de contact, reçoit tes demandes et lance les
              autres sessions.
            </p>
            <button className="btn primary" type="button" disabled={busy} onClick={() => void principale()}>
              Mettre en place la session principale
            </button>
          </div>
        )}
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <div>
            <h3 id="t-machine">Sur quelle machine ?</h3>
            <div className="choices" role="group" aria-labelledby="t-machine">
              {machines.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="choice"
                  aria-pressed={effectiveMachine === m.id}
                  disabled={isFork && m.id !== effectiveMachine}
                  onClick={() => setMachineId(m.id)}
                >
                  <b>
                    <span className="mdot" style={{ background: machineColor(machines, m.id) }} />
                    {m.name}
                  </b>
                  <small>
                    {machineType(m)} · {active(m.id)} session{active(m.id) > 1 ? "s" : ""} active{active(m.id) > 1 ? "s" : ""}
                  </small>
                </button>
              ))}
            </div>
            {isFork && <p className="note">Un fork reste sur la machine de sa session d'origine : l'historique y est stocké.</p>}
            {serveur && (
              <fieldset className="seg stack">
                <legend>Où tourne Claude ?</legend>
                <label>
                  <input type="radio" name="runs" checked={!onNode} onChange={() => setOnNode(false)} /> Sur {serveur.name}, qui agit
                  sur {machine?.name} par SSH
                </label>
                <label>
                  <input type="radio" name="runs" checked={onNode} onChange={() => setOnNode(true)} /> Sur {machine?.name} lui-même
                  (claude-remote doit y être installé)
                </label>
              </fieldset>
            )}
          </div>
          <div>
            <h3 id="t-kind">À quoi la rattacher ?</h3>
            <div className="choices" role="group" aria-labelledby="t-kind">
              {choices.map((c) => (
                <button
                  key={c.kind}
                  type="button"
                  className="choice"
                  aria-pressed={kind === c.kind}
                  disabled={Boolean(c.disabled)}
                  onClick={() => setKind(c.kind)}
                >
                  <b>{c.title}</b>
                  <small>{c.help}</small>
                  {c.disabled && <small className="why">{c.disabled}</small>}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label htmlFor="f-dir">Dossier de travail</label>
            <input id="f-dir" value={isFork && principal ? principal.cwd : cwd} disabled={isFork} onChange={(e) => setCwd(e.target.value)} />
            <label htmlFor="f-mode">Autorisations</label>
            <select id="f-mode" value={mode} disabled={isFork} onChange={(e) => setMode(e.target.value as PermissionMode)}>
              {(Object.keys(MODE) as PermissionMode[]).map((m) => (
                <option key={m} value={m}>
                  {MODE[m]}
                </option>
              ))}
            </select>
            <label htmlFor="f-model">Modèle</label>
            <select id="f-model" value={reglages.model ?? ""} disabled={isFork} onChange={(e) => regle({ model: e.target.value || null })}>
              <option value="">par défaut</option>
              {MODELES.map((m) => (
                <option key={m.id} value={m.id} title={m.aide}>
                  {m.nom}
                </option>
              ))}
            </select>
            <label htmlFor="f-effort">Effort</label>
            <select
              id="f-effort"
              value={reglages.effort ?? ""}
              disabled={isFork}
              onChange={(e) => regle({ effort: (e.target.value || null) as Reglages["effort"] })}
            >
              <option value="">par défaut</option>
              {(Object.keys(EFFORTS) as NonNullable<Reglages["effort"]>[]).map((k) => (
                <option key={k} value={k}>
                  {EFFORTS[k]}
                </option>
              ))}
            </select>
            <label htmlFor="f-consignes">Consignes</label>
            <textarea
              id="f-consignes"
              rows={2}
              maxLength={10000}
              disabled={isFork}
              placeholder="Ajoutées au prompt de la session. Ex. : ne touche pas à store-03."
              value={reglages.consignes ?? ""}
              onChange={(e) => regle({ consignes: e.target.value || null })}
            />
            <span />
            <label className="inline">
              <input type="checkbox" checked={reglages.atelier} disabled={isFork} onChange={(e) => regle({ atelier: e.target.checked })} />
              Charger les agents, skills et CLAUDE.md de la machine
            </label>
            <label htmlFor="f-first">Premier message</label>
            <textarea id="f-first" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </div>
          <p className="note">
            La lecture passe seule. Ce qui modifie la machine attend ton accord ; l'irréversible (formater un
            disque, effacer une grappe RAID…) est toujours refusé.
          </p>
          {error && (
            <p className="formerr" role="alert">
              {error}
            </p>
          )}
          {steps ? (
            <ol className="launch" aria-label="Démarrage">
              {steps.map((st) => (
                <li key={st.label} className={st.state}>
                  <span className="ic">{st.state === "ok" ? "✓" : ""}</span>
                  {st.label}
                </li>
              ))}
            </ol>
          ) : (
            <div className="row">
              <button className="btn primary" type="submit" disabled={!effectiveMachine}>
                Démarrer la session
              </button>
              <span className="note">La session tourne sur la machine choisie, avec ton compte Claude.</span>
            </div>
          )}
        </form>
      </div>
    </>
  );
}
