import { useRef, useState, type CSSProperties } from "react";
import { tokens } from "../contexte";
import { EFFORTS, type Effort, MODELES, nomModele } from "../labels";
import type { Session, SessionEvent } from "../types";

export type Notice = "brief" | "result" | "failed" | "denied" | "batch";

export type Item =
  | { kind: "user"; seq: number; text: string }
  | { kind: "notice"; seq: number; notice: Notice; text: string; from?: string }
  | { kind: "returned"; seq: number; text: string }
  | {
      kind: "launch";
      seq: number;
      approvalId: number;
      title: string;
      machine: string;
      cwd: string;
      prompt: string;
      model: string | null; // proposés par l'orchestrateur pour cette tâche
      effort: Effort | null;
      decision?: "approved" | "denied";
      sessionId?: string;
    }
  | {
      kind: "permission";
      seq: number;
      approvalId: number;
      tool: string;
      input: string;
      reason: string;
      decision?: "approved" | "denied";
      /** Le tour s'est arrêté avant la réponse : plus rien n'attend. */
      expired?: boolean;
    }
  | { kind: "assistant"; seq: number; text: string }
  | { kind: "tool"; seq: number; name: string; input: string; output?: string; isError?: boolean; denied?: string }
  | { kind: "error"; seq: number; text: string }
  | { kind: "cloture"; seq: number; text: string }
  | { kind: "repere"; seq: number; text: string }; // modèle changé, contexte compacté

const str = (v: unknown) => (typeof v === "string" ? v : "");

// Les outils de claude-remote, sous un nom lisible.
const OWN_TOOLS: Record<string, string> = {
  "mcp__claude-remote__start_subsession": "Proposer une sous-session",
  "mcp__claude-remote__list_sessions": "Voir les sessions",
  "mcp__claude-remote__return_result": "Renvoyer le résultat",
};
export const toolLabel = (name: string) => OWN_TOOLS[name] ?? name;

/** Résumé lisible de l'entrée d'un outil : la commande, le fichier ou le motif, sinon le JSON. */
export function describeInput(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "pattern", "url", "title", "summary"]) {
    if (typeof o[key] === "string") return o[key];
  }
  const json = JSON.stringify(o);
  return json === "{}" ? "" : json;
}

/**
 * Transforme les événements en éléments du fil. Un appel d'outil et son résultat sont réunis ;
 * le refus de claude-remote arrive comme un second événement « outil » qu'on fusionne aussi.
 */
export function toItems(events: SessionEvent[]): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, Extract<Item, { kind: "tool" }>>();
  const launches = new Map<number, Extract<Item, { kind: "launch" }>>();
  const permissions = new Map<number, Extract<Item, { kind: "permission" }>>();
  let lastTool: Extract<Item, { kind: "tool" }> | null = null;
  for (const e of events) {
    const p = e.payload;
    switch (e.type) {
      case "user_message":
        // Les messages remis par claude-remote (consigne, résultat d'une sous-session…) ne viennent pas de toi.
        if (typeof p.kind === "string")
          items.push({ kind: "notice", seq: e.seq, notice: p.kind as Notice, text: str(p.text), from: str(p.from_session) });
        else items.push({ kind: "user", seq: e.seq, text: str(p.text) });
        break;
      case "launch_request": {
        const l: Extract<Item, { kind: "launch" }> = {
          kind: "launch",
          seq: e.seq,
          approvalId: Number(p.approval_id),
          title: str(p.title),
          machine: str(p.machine_id),
          cwd: str(p.cwd),
          prompt: str(p.prompt),
          model: str(p.model) || null,
          effort: (str(p.effort) || null) as Effort | null,
        };
        launches.set(l.approvalId, l);
        items.push(l);
        break;
      }
      case "launch_decision": {
        const l = launches.get(Number(p.approval_id));
        if (l) {
          l.decision = p.decision === "approved" ? "approved" : "denied";
          l.sessionId = str(p.session_id) || undefined;
        }
        break;
      }
      case "permission_request": {
        const it: Extract<Item, { kind: "permission" }> = {
          kind: "permission",
          seq: e.seq,
          approvalId: Number(p.approval_id),
          tool: str(p.tool),
          input: describeInput(p.input),
          reason: str(p.reason),
        };
        permissions.set(it.approvalId, it);
        items.push(it);
        break;
      }
      case "permission_decision": {
        const it = permissions.get(Number(p.approval_id));
        if (it) {
          it.decision = p.decision === "approved" ? "approved" : "denied";
          it.expired = p.expired === true;
        }
        break;
      }
      case "result":
        items.push({ kind: "returned", seq: e.seq, text: str(p.summary) });
        break;
      case "assistant_message":
        items.push({ kind: "assistant", seq: e.seq, text: str(p.text) });
        break;
      case "tool": {
        if (p.denied) {
          const reason = str(p.reason) || "refusé";
          const prev = items[items.length - 1];
          if (prev === lastTool && lastTool && lastTool.name === str(p.name) && !lastTool.denied) lastTool.denied = reason;
          else items.push({ kind: "tool", seq: e.seq, name: str(p.name), input: describeInput(p.input), denied: reason });
          break;
        }
        // Refus arrivé juste avant l'appel (le hook passe avant que l'appel nous parvienne) : on réunit.
        const prev = items[items.length - 1];
        if (prev?.kind === "tool" && prev.denied && prev.name === str(p.name) && !tools.has(str(p.id))) {
          if (typeof p.id === "string") tools.set(p.id, prev);
          break;
        }
        const t: Extract<Item, { kind: "tool" }> = {
          kind: "tool",
          seq: e.seq,
          name: str(p.name),
          input: describeInput(p.input),
        };
        if (typeof p.id === "string") tools.set(p.id, t);
        lastTool = t;
        items.push(t);
        break;
      }
      case "tool_result": {
        const t = tools.get(str(p.tool_use_id));
        if (t) {
          t.output = str(p.output);
          t.isError = Boolean(p.is_error);
        }
        break;
      }
      case "error":
        items.push({ kind: "error", seq: e.seq, text: str(p.message) || "erreur" });
        break;
      case "cloture":
        items.push({ kind: "cloture", seq: e.seq, text: str(p.compte_rendu) });
        break;
      case "reglages": {
        const effort = str(p.effort) as Effort;
        const t = `Modèle : ${nomModele(str(p.model))} · effort ${EFFORTS[effort] ?? "par défaut"}, à partir du prochain message`;
        items.push({ kind: "repere", seq: e.seq, text: t });
        break;
      }
      case "compaction": {
        const qui = p.declencheur === "manual" ? "à la demande" : "automatiquement";
        const avant = typeof p.avant === "number" && p.avant > 0 ? ` : ${tokens(p.avant)} tokens résumés` : "";
        items.push({ kind: "repere", seq: e.seq, text: `Contexte compacté ${qui}${avant}` });
        break;
      }
      default:
        break;
    }
  }
  return items;
}

type Choix = { model?: string | null; effort?: Effort | null };
type Decide = (approvalId: number, decision: "approved" | "denied", reglages?: Choix) => Promise<void>;

/** Envoie la réponse à une demande d'accord ; les boutons restent bloqués jusqu'à la décision. */
function useAnswer(approvalId: number, onDecide?: Decide) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function answer(d: "approved" | "denied", reglages?: Choix) {
    if (!onDecide) return;
    setBusy(true);
    setError(null);
    try {
      await onDecide(approvalId, d, reglages);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return { busy, error, answer };
}

function PermissionCard({ it, onDecide }: { it: Extract<Item, { kind: "permission" }>; onDecide?: Decide }) {
  const { busy, error, answer } = useAnswer(it.approvalId, onDecide);
  const head =
    it.expired
      ? "N'attend plus : le tour de Claude s'est arrêté"
      : it.decision === "approved"
        ? "Autorisé par toi"
        : it.decision === "denied"
          ? "Refusé par toi"
          : "Claude demande ton accord";
  const color = it.decision === "approved" ? "var(--ok)" : it.decision ? "var(--muted)" : "var(--warn)";
  return (
    <div
      className={`confirm${it.decision ? " done" : ""}`}
      data-permission={it.approvalId}
      role={it.decision ? undefined : "group"}
      aria-label={it.decision ? undefined : `Demande d'accord : ${it.reason}`}
    >
      <div className="who" style={{ color }}>
        {head} · {it.reason}
      </div>
      <div className="tool">
        <b>{toolLabel(it.tool)}</b>
        {it.input && <span className="out">{it.input}</span>}
      </div>
      {!it.decision && (
        <div className="row">
          <button className="btn primary small" type="button" disabled={busy || !onDecide} onClick={() => void answer("approved")}>
            Autoriser
          </button>
          <button className="btn small" type="button" disabled={busy || !onDecide} onClick={() => void answer("denied")}>
            Refuser
          </button>
          <span className="note">rien ne s'exécute sans ta réponse</span>
        </div>
      )}
      {error && <p className="formerr">{error}</p>}
    </div>
  );
}

function LaunchCard({ it, sessions, onDecide }: { it: Extract<Item, { kind: "launch" }>; sessions: Session[]; onDecide?: Decide }) {
  const { busy, error, answer } = useAnswer(it.approvalId, onDecide);
  const [model, setModel] = useState(it.model ?? "");
  const [effort, setEffort] = useState<string>(it.effort ?? "");
  const change = model !== (it.model ?? "") || effort !== (it.effort ?? "");
  const lancer = () =>
    void answer("approved", change ? { model: model || null, effort: (effort || null) as Effort | null } : undefined);
  const launched = it.sessionId ? sessions.find((s) => s.id === it.sessionId) : undefined;
  const head =
    it.decision === "approved"
      ? "Sous-session lancée avec ton accord"
      : it.decision === "denied"
        ? "Sous-session refusée"
        : "L'orchestrateur propose une sous-session";
  return (
    <div className={`confirm${it.decision === "approved" ? " done" : ""}`} data-launch={it.approvalId}>
      <div className="who" style={{ color: it.decision === "approved" ? "var(--ok)" : it.decision ? "var(--muted)" : "var(--warn)" }}>
        {head} · {it.title}
      </div>
      <div className="kv">
        <span>Machine</span>
        <span className="mono">{it.machine}</span>
        <span>Dossier</span>
        <span className="mono">{it.cwd}</span>
        {it.decision ? (
          <>
            <span>Modèle</span>
            <span>
              {nomModele(launched?.reglages?.model ?? it.model)} · effort{" "}
              {EFFORTS[(launched?.reglages?.effort ?? it.effort) as Effort] ?? "par défaut"}
            </span>
          </>
        ) : (
          <>
            <label htmlFor={`lm-${it.approvalId}`}>Modèle</label>
            <span className="pilote">
              <select id={`lm-${it.approvalId}`} className="chip" value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">Par défaut</option>
                {it.model && !MODELES.some((m) => m.id === it.model) && <option value={it.model}>{it.model}</option>}
                {MODELES.map((m) => (
                  <option key={m.id} value={m.id} title={m.aide}>
                    {m.nom}
                  </option>
                ))}
              </select>
              <select aria-label="Effort" className="chip" value={effort} onChange={(e) => setEffort(e.target.value)}>
                <option value="">Effort par défaut</option>
                {(Object.keys(EFFORTS) as Effort[]).map((k) => (
                  <option key={k} value={k}>
                    Effort {EFFORTS[k]}
                  </option>
                ))}
              </select>
              {(it.model || it.effort) && !change && <span className="note">choisi par Claude pour cette tâche</span>}
            </span>
          </>
        )}
      </div>
      <div className="tool">{it.prompt}</div>
      {!it.decision && (
        <div className="row">
          <button className="btn primary small" type="button" disabled={busy || !onDecide} onClick={lancer}>
            Lancer
          </button>
          <button className="btn small" type="button" disabled={busy || !onDecide} onClick={() => void answer("denied")}>
            Refuser
          </button>
          <span className="note">rien ne démarre sans ton accord</span>
        </div>
      )}
      {error && <p className="formerr">{error}</p>}
      {launched && (
        <a className="fcard" href={`#/session/${launched.id}`} style={{ "--mc": "var(--accent)" } as CSSProperties}>
          <span className="ft">
            <span className="fk">sous-session →</span>
            {launched.title}
          </span>
        </a>
      )}
    </div>
  );
}

interface Props {
  events: SessionEvent[];
  machineName: string;
  color: string;
  running: boolean;
  sessions?: Session[];
  onDecide?: Decide;
  history?: boolean; // historique copié d'un fork : affiché d'un coup, sans animation
}

export function Thread({ events, machineName, color, running, sessions = [], onDecide, history }: Props) {
  // Les éléments déjà là à l'ouverture s'affichent d'un coup ; les suivants arrivent en glissant.
  const firstSeen = useRef<number | null>(null);
  if (firstSeen.current === null && events.length > 0) firstSeen.current = history ? Infinity : events[events.length - 1]!.seq;
  const titleOf = (id?: string) => sessions.find((s) => s.id === id)?.title;
  const items = toItems(events);
  let n = 0;
  const anim = (seq: number) => (firstSeen.current !== null && seq > firstSeen.current ? { "data-new": n++ } : {});

  return (
    <>
      {items.map((it) => {
        const a = anim(it.seq);
        const style = "data-new" in a ? ({ "--d": a["data-new"] } as CSSProperties) : undefined;
        switch (it.kind) {
          case "user":
            return (
              <div key={it.seq} className="m me" {...a} style={style}>
                <div className="who">Toi</div>
                <p className="text">{it.text}</p>
              </div>
            );
          case "notice":
            if (it.notice === "result")
              return (
                <div key={it.seq} className="result" {...a} style={style}>
                  <div className="who">
                    Résultat renvoyé par{" "}
                    {it.from ? <a href={`#/session/${it.from}`}>« {titleOf(it.from) ?? "une sous-session"} »</a> : "une sous-session"}
                  </div>
                  <p className="text">{it.text.replace(/^Résultat de la sous-session[^\n]*\n/, "")}</p>
                </div>
              );
            if (it.notice === "failed")
              return (
                <div key={it.seq} className="errbox" {...a} style={style}>
                  {it.text}
                </div>
              );
            return (
              <div key={it.seq} className="copied" {...a} style={style}>
                {it.notice === "brief" && (
                  <div className="who">
                    Consigne de {it.from ? <a href={`#/session/${it.from}`}>« {titleOf(it.from) ?? "l'orchestrateur"} »</a> : "l'orchestrateur"}
                  </div>
                )}
                <p className="text">{it.notice === "brief" ? it.text.replace(/^Consigne de l'orchestrateur[^\n]*\n/, "") : it.text}</p>
              </div>
            );
          case "cloture":
            return (
              <div key={it.seq} className="result cloture" {...a} style={style}>
                <div className="who">Session close</div>
                <p className="text">{it.text || "Sans compte rendu."}</p>
              </div>
            );
          case "returned":
            return (
              <div key={it.seq} className="result" {...a} style={style}>
                <div className="who">Renvoyé à la session principale</div>
                <p className="text">{it.text}</p>
              </div>
            );
          case "launch":
            return (
              <div key={it.seq} {...a} style={style}>
                <LaunchCard it={it} sessions={sessions} onDecide={onDecide} />
              </div>
            );
          case "permission":
            return (
              <div key={it.seq} {...a} style={style}>
                <PermissionCard it={it} onDecide={onDecide} />
              </div>
            );
          case "assistant":
            return (
              <div key={it.seq} className="m" {...a} style={style}>
                <div className="who">Claude</div>
                <p className="text">{it.text}</p>
              </div>
            );
          case "tool":
            return (
              <div
                key={it.seq}
                className={`tool${it.denied ? " denied" : ""}${it.isError ? " err" : ""}`}
                {...a}
                style={style}
              >
                <b>
                  {toolLabel(it.name)}
                  {it.input ? ` · ${it.input}` : ""}
                </b>
                {it.denied && <span className="why">Refusé par claude-remote : {it.denied}</span>}
                {it.output && !it.denied && <span className="out">{it.output}</span>}
              </div>
            );
          case "repere":
            return (
              <div key={it.seq} className="repere" {...a} style={style}>
                <span>{it.text}</span>
              </div>
            );
          case "error":
            return (
              <div key={it.seq} className="errbox" role="alert" {...a} style={style}>
                {it.text}
              </div>
            );
        }
      })}
      {running && (
        <div className="typing" style={{ "--mc": color } as CSSProperties}>
          <span className="d">
            <i />
            <i />
            <i />
          </span>
          Claude travaille sur {machineName}…
        </div>
      )}
    </>
  );
}
