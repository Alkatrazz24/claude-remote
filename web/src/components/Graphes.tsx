import { useEffect, useId, useState } from "react";
import { api } from "../api";
import { hhmm } from "../labels";
import { octets } from "../sante";
import type { Mesure } from "../types";

/* Graphes façon Beszel : petites aires en dégradé, une carte par mesure, curseur commun à toutes les cartes. */

export type Periode = "1h" | "24h" | "7j";

/** Les mesures d'une machine sur une période, relues à chaque nouveau relevé (`cle` change). */
export function useMesures(machineId: string, periode: Periode, cle?: string | null): Mesure[] {
  const [mesures, setMesures] = useState<Mesure[]>([]);
  useEffect(() => {
    let vivant = true;
    api.mesures(machineId, periode).then(
      (m) => vivant && setMesures(m),
      () => vivant && setMesures([]),
    );
    return () => {
      vivant = false;
    };
  }, [machineId, periode, cle]);
  return mesures;
}

/** Tracé d'une aire : la ligne et sa surface fermée jusqu'en bas. */
function traces(valeurs: number[], max: number, L: number, H: number) {
  const n = valeurs.length;
  const pts = valeurs.map((v, i) => [(i / Math.max(1, n - 1)) * L, H - (Math.min(max, Math.max(0, v)) / max) * H] as const);
  const ligne = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  return { ligne, aire: `${ligne}L${L},${H}L0,${H}Z` };
}

function Aire({ valeurs, couleur, max, L, H }: { valeurs: number[]; couleur: string; max: number; L: number; H: number }) {
  const id = useId();
  const { ligne, aire } = traces(valeurs, max, L, H);
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={couleur} stopOpacity={0.35} />
          <stop offset="1" stopColor={couleur} stopOpacity={0.02} />
        </linearGradient>
      </defs>
      <path d={aire} fill={`url(#${id})`} />
      <path d={ligne} className="l" stroke={couleur} fill="none" />
    </>
  );
}

/** Mini-courbe sans axe, pour une cellule de tableau ou un chiffre clé. */
export function Spark({ valeurs, couleur, max = 100, className = "spark" }: { valeurs: number[]; couleur: string; max?: number; className?: string }) {
  if (valeurs.length < 2) return <svg className={className} aria-hidden="true" />;
  return (
    <svg className={className} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <Aire valeurs={valeurs} couleur={couleur} max={max} L={100} H={30} />
    </svg>
  );
}

interface Serie {
  label: string;
  couleur: string;
  valeurs: number[];
}

function Graphe({
  titre,
  sous,
  series,
  ts,
  max,
  format,
  survol,
  setSurvol,
}: {
  titre: string;
  sous: string;
  series: Serie[];
  ts: string[];
  max: number;
  format: (v: number) => string;
  survol: number | null;
  setSurvol: (i: number | null) => void;
}) {
  const L = 600;
  const H = 130;
  const n = ts.length;
  const i = survol === null ? n - 1 : Math.min(survol, n - 1);
  const x = (k: number) => (k / Math.max(1, n - 1)) * L;
  return (
    <figure className="graphe" style={{ margin: 0 }}>
      <header>
        <b>{titre}</b>
        <small>{sous}</small>
        <span className="v">{series.map((s) => format(s.valeurs[i] ?? 0)).join(" · ")}</span>
      </header>
      <svg
        viewBox={`0 0 ${L} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${titre} : ${series.map((s) => `${s.label} ${format(s.valeurs[n - 1] ?? 0)}`).join(", ")}`}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setSurvol(Math.round(((e.clientX - r.left) / r.width) * (n - 1)));
        }}
        onMouseLeave={() => setSurvol(null)}
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={L} y1={H * f} y2={H * f} className="grid-l" />
        ))}
        {series.map((s) => (
          <Aire key={s.label} valeurs={s.valeurs} couleur={s.couleur} max={max} L={L} H={H} />
        ))}
        {survol !== null && <line x1={x(i)} x2={x(i)} y1={0} y2={H} className="curseur" />}
      </svg>
      <div className="axe">
        <span>{hhmm(ts[0])}</span>
        {survol !== null && <span>{hhmm(ts[i])}</span>}
        <span>{hhmm(ts[n - 1])}</span>
      </div>
      {series.length > 1 && (
        <div className="leg">
          {series.map((s) => (
            <span key={s.label}>
              <i style={{ background: s.couleur }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}

/** Débit en octets par seconde entre deux relevés de compteurs cumulés (0 si le compteur est reparti de zéro). */
export function debits(mesures: Mesure[], cle: "rx_octets" | "tx_octets"): number[] {
  return mesures.map((m, k) => {
    const p = mesures[k - 1];
    if (!p) return 0;
    const dt = (Date.parse(m.ts) - Date.parse(p.ts)) / 1000;
    return dt > 0 ? Math.max(0, (m[cle] - p[cle]) / dt) : 0;
  });
}

const pct = (v: number) => `${Math.round(v)} %`;

/** L'historique d'une machine : une carte par mesure (CPU, mémoire, disque, réseau), curseur partagé. */
export function Historique({ mesures }: { mesures: Mesure[] }) {
  const [survol, setSurvol] = useState<number | null>(null);
  if (mesures.length < 2) return <p className="note">Pas encore assez de relevés (un par minute).</p>;
  const ts = mesures.map((m) => m.ts);
  const rx = debits(mesures, "rx_octets");
  const tx = debits(mesures, "tx_octets");
  const commun = { ts, survol, setSurvol };
  return (
    <div className="graphes">
      <Graphe {...commun} titre="CPU" sous="utilisation" max={100} format={pct} series={[{ label: "CPU", couleur: "var(--g-cpu)", valeurs: mesures.map((m) => m.cpu) }]} />
      <Graphe {...commun} titre="Mémoire" sous="utilisée" max={100} format={pct} series={[{ label: "Mémoire", couleur: "var(--g-ram)", valeurs: mesures.map((m) => m.ram) }]} />
      <Graphe {...commun} titre="Disque" sous="le plus plein" max={100} format={pct} series={[{ label: "Disque", couleur: "var(--g-disque)", valeurs: mesures.map((m) => m.disque) }]} />
      <Graphe
        {...commun}
        titre="Réseau"
        sous="reçu, envoyé"
        max={Math.max(1, ...rx, ...tx) * 1.15}
        format={(v) => `${octets(v)}/s`}
        series={[
          { label: "Reçu", couleur: "var(--g-rx)", valeurs: rx },
          { label: "Envoyé", couleur: "var(--g-tx)", valeurs: tx },
        ]}
      />
    </div>
  );
}
