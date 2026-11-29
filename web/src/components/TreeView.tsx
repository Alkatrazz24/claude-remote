import { useMemo, useState } from "react";
import { api } from "../api";
import { KIND, hhmm, machineColor, nomModele } from "../labels";
import { ROW, envDeSession, lanePath, layoutTree, rowY } from "../tree";
import type { Machine, Session } from "../types";
import { Activite } from "./Activite";
import { MachineTag, Pill, useToast } from "./bits";
import { Nettoyer, SupprimerSession } from "./SupprimerSession";

interface Props {
  sessions: Session[];
  machines: Machine[];
  onCreated: (s: Session) => void;
  onDeleted?: (ids: string[]) => void;
  reducedMotion?: boolean;
}

const DUR = 1.6;

export function TreeGraph({
  sessions,
  machines,
  selected,
  onSelect,
  reducedMotion,
}: {
  sessions: Session[];
  machines: Machine[];
  selected: string | null;
  onSelect: (id: string) => void;
  reducedMotion?: boolean;
}) {
  const layout = useMemo(() => layoutTree(sessions, hhmm), [sessions]);
  // Le dessin se déroule quand la forme de l'arbre change, pas à chaque message.
  const shape = layout.lanes.map((l) => `${l.session.id}:${l.session.status}`).join("|");
  const anim = !reducedMotion;
  const { width: W, height: H } = layout;

  return (
    <div className="graph">
      <div className="ggrid">
        <div className="glabels">
          <div className="gaxis">session</div>
          {layout.lanes.map((l) => (
            <button
              key={l.session.id}
              type="button"
              onClick={() => onSelect(l.session.id)}
              {...(selected === l.session.id ? { "aria-current": true as const } : {})}
            >
              <span className="gt" style={{ paddingLeft: l.depth * 12 }}>
                {l.session.title}
              </span>
              <span className="gs">
                <MachineTag
                  name={machines.find((m) => m.id === l.session.machine_id)?.name ?? l.session.machine_id}
                  color={machineColor(machines, l.session.machine_id)}
                />
                {l.session.reglages?.model && <span className="chip modele">{nomModele(l.session.reglages.model)}</span>}
                <Pill status={l.session.status} />
              </span>
            </button>
          ))}
        </div>
        <div>
          <svg width={W} height={28} aria-hidden="true">
            {layout.ticks.map((t) => (
              <text key={`${t.x}-${t.label}`} x={t.x} y={18} textAnchor={t.now ? "end" : "middle"}>
                {t.label}
              </text>
            ))}
          </svg>
          <svg key={shape} width={W} height={H} role="img" aria-label="Arbre des sessions dans le temps">
            {anim && (
              <defs>
                <clipPath id="reveal">
                  <rect x={0} y={0} height={H} width={0}>
                    <animate attributeName="width" from="0" to={W} dur={`${DUR}s`} fill="freeze" calcMode="spline" keySplines=".3 .1 .3 1" keyTimes="0;1" />
                  </rect>
                </clipPath>
              </defs>
            )}
            {layout.lanes.map((l) => (
              <line key={`bg-${l.row}`} className="lane-bg" x1={0} y1={(l.row + 1) * ROW} x2={W} y2={(l.row + 1) * ROW} />
            ))}
            <g clipPath={anim ? "url(#reveal)" : undefined}>
              {layout.lanes.map((l) => (
                <path
                  key={l.session.id}
                  className="lane"
                  data-kind={l.session.kind}
                  d={lanePath(l)}
                  stroke={machineColor(machines, l.session.machine_id)}
                  strokeWidth={l.session.kind === "principal" ? 3 : 2}
                  strokeDasharray={l.dashed ? "5 4" : undefined}
                />
              ))}
            </g>
            {layout.lanes.map((l) => {
              const y = rowY(l.row);
              const c = machineColor(machines, l.session.machine_id);
              const st = l.session.status;
              const end =
                st === "done" ? "var(--ok)" : st === "waiting_approval" ? "var(--warn)" : st === "running" ? "var(--run)" : st === "error" ? "var(--crit)" : "var(--idle)";
              const startX = l.parentRow != null ? l.x0 + 32 : l.x0;
              const r = l.session.kind === "principal" ? 6 : 5;
              const begin = (x: number) => `${((x / W) * DUR).toFixed(2)}s`;
              return (
                <g key={l.session.id} data-session={l.session.id}>
                  <circle cx={startX} cy={y} r={r} fill="var(--panel)" stroke={c} strokeWidth={2}>
                    {anim && <animate attributeName="r" values={`0;${r + 2};${r}`} dur=".35s" begin={begin(startX)} fill="freeze" />}
                  </circle>
                  <circle cx={l.x1} cy={y} r={6} fill={end} className={st === "running" || st === "waiting_approval" ? "pulse" : undefined}>
                    {anim && <animate attributeName="r" values="0;9;6" dur=".4s" begin={begin(l.x1)} fill="freeze" />}
                  </circle>
                  {anim && st === "running" && l.x1 > startX && (
                    <circle r={3.5} fill={c} opacity={0.9}>
                      <animateMotion dur={`${(1.2 + (l.x1 - startX) / 120).toFixed(1)}s`} repeatCount="indefinite" path={`M${startX} ${y} L${l.x1} ${y}`} />
                    </circle>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}

function Detail({
  s,
  sessions,
  machines,
  onCreated,
  onDeleted,
}: {
  s: Session;
  sessions: Session[];
  machines: Machine[];
  onCreated: (s: Session) => void;
  onDeleted: (ids: string[]) => void;
}) {
  const toast = useToast();
  const parent = s.parent_id ? sessions.find((x) => x.id === s.parent_id) : undefined;
  const what =
    s.kind === "principal"
      ? "Reçoit tes demandes, les découpe et lance des sous-sessions sur la bonne machine."
      : s.kind === "sub"
        ? "Nouvelle session avec une consigne courte. Elle démarre avec un contexte vide."
        : s.kind === "independent"
          ? "Session à part, hors de l'arbre : rien n'est renvoyé à la session principale."
          : `Copie de l'historique de « ${parent?.title ?? "?"} » au moment du fork. Sert à essayer une autre piste sans toucher à la session d'origine.`;
  async function fork() {
    try {
      const f = await api.fork(s.id);
      toast(`Fork créé depuis « ${s.title} »`);
      onCreated(f);
    } catch (e) {
      toast((e as Error).message);
    }
  }
  return (
    <div className="detail" key={s.id}>
      <div>
        <div className="row" style={{ marginBottom: 6 }}>
          <h3>{s.title}</h3>
          <Pill status={s.status} />
        </div>
        <p className="note" style={{ fontSize: ".86rem" }}>
          {what}
        </p>
      </div>
      <div className="kv">
        <span>Type</span>
        <span>{KIND[s.kind]}</span>
        <span>Machine</span>
        <span>
          <MachineTag name={machines.find((m) => m.id === s.machine_id)?.name ?? s.machine_id} color={machineColor(machines, s.machine_id)} />
        </span>
        <span>Dossier</span>
        <span className="mono">{s.cwd}</span>
        {parent && (
          <>
            <span>Issue de</span>
            <span>
              {parent.title}
              {s.fork_point != null ? ` · étape ${s.fork_point}` : ""}
            </span>
          </>
        )}
      </div>
      <Activite s={s} />
      <div className="kv">
        <span />
        <span className="row">
          <a className="btn primary small" href={`#/session/${s.id}`}>
            Ouvrir
          </a>
          <button className="btn small" type="button" onClick={() => void fork()} disabled={!s.sdk_session_id || s.status === "running"}>
            Forker
          </button>
          <SupprimerSession key={s.id} s={s} sessions={sessions} onDeleted={onDeleted} />
        </span>
      </div>
    </div>
  );
}

/** L'arbre, sa légende et le détail de la session choisie : la page « Arbre des sessions » et l'onglet « Sessions »
 * d'un environnement. */
export function ArbreSessions({ sessions, machines, onCreated, onDeleted = () => undefined, reducedMotion }: Props) {
  const [picked, setPicked] = useState<string | null>(null);
  const selected = sessions.find((s) => s.id === picked) ?? sessions[0];
  if (sessions.length === 0)
    return (
      <p className="empty">
        Pas encore de session ici. <a href="#/nouvelle">Démarre la première</a>.
      </p>
    );
  const vues = new Set(sessions.flatMap((s) => [s.machine_id, s.runs_on]));
  return (
    <>
      <TreeGraph sessions={sessions} machines={machines} selected={selected?.id ?? null} onSelect={setPicked} reducedMotion={reducedMotion} />
      <div className="legend">
        <span>
          <svg width="30" height="8">
            <line x1="0" y1="4" x2="30" y2="4" stroke="var(--muted)" strokeWidth="2" />
          </svg>{" "}
          session ou sous-session (contexte neuf)
        </span>
        <span>
          <svg width="30" height="8">
            <line x1="0" y1="4" x2="30" y2="4" stroke="var(--muted)" strokeWidth="2" strokeDasharray="5 4" />
          </svg>{" "}
          fork (historique copié)
        </span>
        {machines
          .filter((m) => vues.has(m.id))
          .map((m) => (
            <MachineTag key={m.id} name={m.name} color={machineColor(machines, m.id)} />
          ))}
      </div>
      {selected && <Detail s={selected} sessions={sessions} machines={machines} onCreated={onCreated} onDeleted={onDeleted} />}
      <Nettoyer sessions={sessions} onDeleted={onDeleted} />
    </>
  );
}

const HORS = "hors";

/** Toutes les sessions, ou celles d'un environnement (un serveur et ses nœuds). */
export function TreeView(props: Props) {
  const { sessions, machines } = props;
  const [env, setEnv] = useState<string | null>(null);
  const serveurs = machines.filter((m) => m.kind === "serveur");
  const parEnv = useMemo(() => new Map(sessions.map((s) => [s.id, envDeSession(s, machines) ?? HORS])), [sessions, machines]);
  const vues = env ? sessions.filter((s) => parEnv.get(s.id) === env) : sessions;
  const filtre = (id: string | null, label: string) => (
    <button key={id ?? "tous"} type="button" className="fchip" aria-pressed={env === id} onClick={() => setEnv(id)}>
      {label} <small>{id ? sessions.filter((s) => parEnv.get(s.id) === id).length : sessions.length}</small>
    </button>
  );
  return (
    <>
      <div className="head">
        <div>
          <h1>Arbre des sessions</h1>
          <p>Qui a lancé quoi, sur quelle machine, et où en est chaque branche</p>
        </div>
      </div>
      <div className="pad">
        {serveurs.length > 0 && sessions.length > 0 && (
          <div className="row small" role="group" aria-label="Environnement">
            {filtre(null, "Tous")}
            {serveurs.map((m) => filtre(m.id, m.name))}
            {filtre(HORS, "Hors environnement")}
          </div>
        )}
        <ArbreSessions {...props} sessions={vues} />
      </div>
    </>
  );
}
