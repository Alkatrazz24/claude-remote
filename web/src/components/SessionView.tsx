import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { resumeContexte } from "../contexte";
import { KIND, MODE, hhmm, machineColor } from "../labels";
import type { Machine, Reglages, Session, SessionEvent } from "../types";
import { MachineTag, Pill, useToast } from "./bits";
import { Activite } from "./Activite";
import { ChoixModele, DetailContexte, JaugeContexte } from "./PiloteSession";
import { MiniTree } from "./MiniTree";
import { SupprimerSession } from "./SupprimerSession";
import { Thread } from "./Thread";
import { Cloturer, RemarquesReview } from "./Equipe";

interface Props {
  session: Session;
  sessions: Session[];
  machines: Machine[];
  events: SessionEvent[] | undefined;
  parentEvents?: SessionEvent[]; // pour un fork : l'historique de la session d'origine
  loadEvents: (id: string) => Promise<void>;
  onCreated: (s: Session) => void;
  onDeleted: (ids: string[]) => void;
}

export function SessionView({ session: s, sessions, machines, events, parentEvents, loadEvents, onCreated, onDeleted }: Props) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cloture, setCloture] = useState(false);
  const fil = useRef<HTMLDivElement>(null);
  // Le fil suit les nouveaux messages tant qu'on est en bas ; si on remonte lire, il ne bouge plus.
  const [enBas, setEnBas] = useState(true);
  const [nouveaux, setNouveaux] = useState(0);
  const machine = machines.find((m) => m.id === s.machine_id);
  const color = machineColor(machines, s.machine_id);
  const parent = s.parent_id ? sessions.find((x) => x.id === s.parent_id) : undefined;
  const canSend = s.status === "waiting_input" || s.status === "error";
  const ctx = resumeContexte(events);

  useEffect(() => {
    if (!events) void loadEvents(s.id);
  }, [s.id, events, loadEvents]);

  // Un fork affiche l'historique copié de sa session d'origine, jusqu'au point de fork.
  const forkParent = s.kind === "fork" ? s.parent_id : null;
  useEffect(() => {
    if (forkParent && !parentEvents) void loadEvents(forkParent);
  }, [forkParent, parentEvents, loadEvents]);
  const copied = forkParent && parentEvents ? parentEvents.filter((e) => e.seq <= (s.fork_point ?? Infinity)) : [];

  const decide = async (id: number, decision: "approved" | "denied", reglages?: Partial<Pick<Reglages, "model" | "effort">>) => {
    await api.decide(id, decision, reglages);
    toast(decision === "approved" ? "Sous-session lancée" : "Proposition refusée");
  };

  const allerEnBas = (doux = true) => {
    const el = fil.current;
    if (el) el.scrollTo?.({ top: el.scrollHeight, behavior: doux ? "smooth" : "auto" });
    setNouveaux(0);
  };
  // Nouvelle session ouverte : directement au dernier message.
  useEffect(() => {
    setEnBas(true);
    setNouveaux(0);
    requestAnimationFrame(() => allerEnBas(false));
  }, [s.id]);
  const nb = events?.length ?? 0;
  const vu = useRef(nb);
  useEffect(() => {
    const plus = nb - vu.current;
    vu.current = nb;
    if (enBas) allerEnBas();
    else if (plus > 0) setNouveaux((n) => n + plus);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seulement à l'arrivée d'événements
  }, [nb, s.status]);
  const surDefilement = () => {
    const el = fil.current;
    if (!el) return;
    const bas = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setEnBas(bas);
    if (bas) setNouveaux(0);
  };

  async function send() {
    const t = text.trim();
    if (!t || !canSend) return;
    setBusy(true);
    setError(null);
    try {
      await api.send(s.id, t);
      setText("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function fork() {
    try {
      const f = await api.fork(s.id);
      toast(`Fork créé depuis « ${s.title} »`);
      onCreated(f);
    } catch (e) {
      toast((e as Error).message);
    }
  }

  async function review() {
    try {
      const r = await api.review(s.id);
      toast("Review ponytail lancée");
      onCreated(r);
    } catch (e) {
      toast((e as Error).message);
    }
  }
  const estReview = s.kind === "fork" && s.title.startsWith("Review ponytail");
  const occupee = s.status === "running" || s.status === "waiting_approval";

  const origin =
    s.kind === "fork" && parent
      ? `Fork de « ${parent.title} »${s.fork_point != null ? ` à l'étape ${s.fork_point}` : ""} · l'historique jusque-là est copié, la suite est indépendante.`
      : s.kind === "sub" && parent
        ? `Sous-session de « ${parent.title} » · contexte neuf.`
        : null;

  return (
    <>
      <div className="head">
        <div>
          <h1>{s.title}</h1>
          <p>
            {KIND[s.kind]} · {machine?.name ?? s.machine_id}
            {s.runs_on ? ` depuis ${machines.find((m) => m.id === s.runs_on)?.name ?? s.runs_on}` : ""} ·{" "}
            <span className="mono">{s.cwd}</span>
          </p>
        </div>
        <div className="row">
          <Pill status={s.status} />
          {!estReview && (
            <button
              type="button"
              className="btn small"
              onClick={() => void review()}
              disabled={!s.sdk_session_id || occupee}
              title="Un fork relit tout ce que la session a fait, sans rien modifier"
            >
              ◆ Review ponytail
            </button>
          )}
          {s.status !== "done" && (
            <button type="button" className="btn small" onClick={() => setCloture(true)} disabled={occupee}>
              Clore…
            </button>
          )}
        </div>
        {cloture && <Cloturer s={s} sessions={sessions} onClose={() => setCloture(false)} />}
      </div>
      <div className="sess">
        <div className="chat">
          <div className="msgs" aria-live="polite" ref={fil} onScroll={surDefilement}>
            {copied.length > 0 && parent && (
              <div className="history" aria-label={`Historique copié de « ${parent.title} »`}>
                <Thread events={copied} machineName={machine?.name ?? s.machine_id} color={color} running={false} sessions={sessions} history />
              </div>
            )}
            {origin && <div className="copied">{origin}</div>}
            {events === undefined ? (
              <p className="empty">Chargement…</p>
            ) : (
              <Thread
                events={events}
                machineName={machine?.name ?? s.machine_id}
                color={color}
                running={s.status === "running"}
                sessions={sessions}
                onDecide={decide}
              />
            )}
            {estReview && events && <RemarquesReview s={s} events={events} relue={parent} />}
            {events?.length === 0 && s.kind === "fork" && (
              <p className="note">Écris ci-dessous pour poursuivre cette branche.</p>
            )}
            {!enBas && (
              <button type="button" className="btn small en-bas" onClick={() => allerEnBas()}>
                ↓ {nouveaux > 0 ? `${nouveaux} nouveau${nouveaux > 1 ? "x" : ""}` : "Aller en bas"}
              </button>
            )}
          </div>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <label className="note" htmlFor="cmp">
              Message à « {s.title} »
            </label>
            <textarea
              id="cmp"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={
                s.status === "running"
                  ? "Claude travaille, attends la fin du tour…"
                  : s.kind === "principal"
                    ? "Demande quelque chose au cluster…"
                    : "Réponds à cette session…"
              }
            />
            {error && <p className="formerr">{error}</p>}
            <div className="row">
              <span className="chip">
                Sur <MachineTag name={machine?.name ?? s.machine_id} color={color} />
              </span>
              <span className="chip">Mode : {MODE[s.permission_mode].toLowerCase()}</span>
              <span style={{ flex: 1 }} />
              <ChoixModele s={s} ctx={ctx} />
              <JaugeContexte ctx={ctx} />
              <button className="btn primary" type="submit" disabled={!canSend || busy || !text.trim()}>
                Envoyer
              </button>
            </div>
          </form>
        </div>
        <div className="side">
          <div>
            <h2>Cette session</h2>
            <div className="kv">
              <span>Type</span>
              <span>{KIND[s.kind]}</span>
              <span>Machine</span>
              <span>
                <MachineTag name={machine?.name ?? s.machine_id} color={color} />
              </span>
              <span>Dossier</span>
              <span className="mono">{s.cwd}</span>
              <span>Démarrée</span>
              <span>{hhmm(s.created_at)}</span>
              {parent && (
                <>
                  <span>Issue de</span>
                  <a href={`#/session/${parent.id}`}>{parent.title}</a>
                </>
              )}
              <span>État</span>
              <span>
                <Pill status={s.status} />
              </span>
            </div>
          </div>
          <div>
            <h2>Réglages et activité</h2>
            <Activite s={s} />
          </div>
          <div>
            <h2>Contexte</h2>
            <DetailContexte ctx={ctx} />
          </div>
          <div>
            <h2>Arbre</h2>
            <MiniTree sessions={sessions} machines={machines} current={s.id} />
          </div>
          <a className="btn" href="#/arbre" style={{ textAlign: "center" }}>
            Voir l'arbre complet
          </a>
          <div className="row">
            <button
              className="btn small"
              type="button"
              onClick={() => void fork()}
              disabled={!s.sdk_session_id || s.status === "running"}
              title={s.sdk_session_id ? "Nouvelle session avec l'historique de celle-ci" : "Rien à forker avant la fin du premier tour"}
            >
              Forker ici
            </button>
            <SupprimerSession s={s} sessions={sessions} onDeleted={onDeleted} />
          </div>
        </div>
      </div>
    </>
  );
}
