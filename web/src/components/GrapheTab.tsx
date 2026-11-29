import { useMemo, useState } from "react";
import { api } from "../api";
import { chemin, construire, dependants, disposer, enPanne, H, L, voisins, type Graphe, type TypeNoeud } from "../graphe";
import type { EtatMachine, Machine, Session } from "../types";
import { useToast } from "./bits";

/* Onglet Graphe d'un cluster : ce que porte chaque machine et ce qui en dépend, avec le Claude Graphe pour creuser. */

const TYPES: [TypeNoeud, string, string][] = [
  ["machine", "Machines", "var(--accent)"],
  ["service", "Services", "var(--ok)"],
  ["logiciel", "Logiciels", "var(--warn)"],
  ["skill", "Skills", "var(--run)"],
];
const COULEUR = Object.fromEntries(TYPES.map(([t, , c]) => [t, c])) as Record<TypeNoeud, string>;

interface Surlignage {
  titre: string;
  ids: Set<string>;
}

interface Props {
  membres: Machine[]; // le serveur d'abord, puis ses nœuds
  etats: Record<string, EtatMachine>;
  skills: string[];
  equipeId?: string; // le serveur dont l'équipe répond (par défaut le premier membre)
  onCreated: (s: Session) => void;
}

export function GrapheTab({ membres, etats, skills, equipeId, onCreated }: Props) {
  const g: Graphe = useMemo(() => construire(membres, etats, skills), [membres, etats, skills]);
  const pos = useMemo(() => disposer(g), [g]);
  const [types, setTypes] = useState<Record<TypeNoeud, boolean>>({ machine: true, service: true, logiciel: false, skill: true });
  const [sel, setSel] = useState<string | null>(null);
  const [depuis, setDepuis] = useState<string | null>(null); // en attente du second clic d'un chemin
  const [sur, setSur] = useState<Surlignage | null>(null);
  const toast = useToast();
  const serveur = membres[0];
  const nom = (id: string) => g.noeuds.find((n) => n.id === id)?.label ?? id;
  const noeud = sel ? g.noeuds.find((n) => n.id === sel) : undefined;
  const hi = sur?.ids ?? (sel ? voisins(g, sel) : null);
  const visible = new Set(g.noeuds.filter((n) => types[n.type]).map((n) => n.id));
  const degre = (id: string) => g.liens.filter((l) => l.de === id || l.vers === id).length;
  const plusRelies = g.noeuds
    .map((n) => [n.id, degre(n.id)] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);

  const casse = (id: string) => {
    const ids = dependants(g, id);
    setSur({ titre: `Si ${nom(id)} tombe : ${ids.size - 1} élément(s) touché(s)`, ids });
  };
  const cliquer = (id: string) => {
    if (depuis && depuis !== id) {
      const ids = chemin(g, depuis, id);
      setSur({ titre: ids.size ? `Chemin de ${nom(depuis)} à ${nom(id)} : ${ids.size - 1} lien(s)` : `Aucun chemin de ${nom(depuis)} à ${nom(id)}`, ids });
      setDepuis(null);
    } else setSur(null);
    setSel(id);
  };
  const demander = async (question: string) => {
    const equipe = equipeId ?? serveur?.id;
    if (!equipe) return;
    try {
      onCreated(await api.ouvrirMembre(equipe, "graphe", question));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const pannes = enPanne(g);

  return (
    <div className="graphe-grid">
      <section className="bloc">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>Graphe de {serveur?.name}</h2>
          <div className="filtres" role="group" aria-label="Types affichés">
            {TYPES.map(([t, label]) => (
              <button key={t} type="button" aria-pressed={types[t]} onClick={() => setTypes((x) => ({ ...x, [t]: !x[t] }))}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="row wrap">
          {serveur && (
            <button type="button" className="chip" onClick={() => casse(serveur.id)}>
              Qu'est-ce qui casse si {serveur.name} tombe ?
            </button>
          )}
          <button type="button" className="chip" onClick={() => setSur({ titre: `${pannes.size} élément(s) en panne ou injoignable(s)`, ids: pannes })}>
            En panne ou injoignable
          </button>
          {(sur || sel) && (
            <button
              type="button"
              className="chip"
              onClick={() => {
                setSur(null);
                setSel(null);
                setDepuis(null);
              }}
            >
              ✕ effacer
            </button>
          )}
        </div>
        {depuis && <p className="note">Clique l'élément d'arrivée du chemin depuis {nom(depuis)}.</p>}
        {sur && (
          <p className="brief" role="status">
            {sur.titre}
          </p>
        )}
        <div className="cgraphe">
          <svg viewBox={`0 0 ${L} ${H}`} width="100%" role="img" aria-label={`Graphe du cluster ${serveur?.name ?? ""}`}>
            {g.liens.map((l) => {
              if (!visible.has(l.de) || !visible.has(l.vers)) return null;
              const [x1, y1] = pos.get(l.de)!;
              const [x2, y2] = pos.get(l.vers)!;
              const on = hi?.has(l.de) && hi.has(l.vers);
              return (
                <line
                  key={`${l.de}>${l.vers}`}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={on ? "var(--run)" : "var(--line)"}
                  strokeWidth={on ? 2 : 1.2}
                  strokeDasharray={l.type === "skill de" || l.type === "installé sur" ? "3 4" : undefined}
                  opacity={hi && !on ? 0.25 : 1}
                >
                  <title>{`${nom(l.de)} ${l.type} ${nom(l.vers)}`}</title>
                </line>
              );
            })}
            {g.noeuds.map((n) => {
              if (!visible.has(n.id)) return null;
              const [x, y] = pos.get(n.id)!;
              const r = n.type === "machine" ? 13 : 5 + Math.min(5, degre(n.id));
              return (
                <g
                  key={n.id}
                  className="gn"
                  role="button"
                  tabIndex={0}
                  aria-label={`${n.label} (${n.type}${n.panne ? ", en panne" : ""})`}
                  aria-pressed={sel === n.id}
                  opacity={hi && !hi.has(n.id) ? 0.25 : 1}
                  onClick={() => cliquer(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      cliquer(n.id);
                    }
                  }}
                >
                  <circle
                    cx={x}
                    cy={y}
                    r={r}
                    fill={COULEUR[n.type]}
                    fillOpacity={n.type === "machine" ? 0.9 : 0.75}
                    stroke={sel === n.id ? "var(--fg)" : n.panne ? "var(--crit)" : "var(--panel)"}
                    strokeWidth={sel === n.id || n.panne ? 2.5 : 1.5}
                  />
                  <text x={x} y={y + r + 12} textAnchor="middle" style={n.type === "machine" ? { fontWeight: 600 } : undefined}>
                    {n.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
        <div className="legend">
          {TYPES.map(([t, label, c]) => (
            <span key={t}>
              <i className="sq" style={{ background: c }} /> {label.toLowerCase()}
            </span>
          ))}
          <span>pointillés : installé sur, skill de</span>
          <span>
            <i className="sq" style={{ background: "var(--crit)" }} /> contour rouge : en panne ou injoignable
          </span>
        </div>
      </section>
      <div className="graphe-cote">
        <section className="bloc">
          <h2>Élément</h2>
          {noeud ? (
            <>
              <p>
                <b>{noeud.label}</b> <span className="note">· {noeud.type}</span>
              </p>
              <ul className="checks">
                {g.liens
                  .filter((l) => l.de === noeud.id || l.vers === noeud.id)
                  .map((l) => (
                    <li key={`${l.de}>${l.vers}`}>
                      {l.de === noeud.id ? (
                        <span>
                          → <b>{l.type}</b> {nom(l.vers)}
                        </span>
                      ) : (
                        <span>
                          ← {nom(l.de)} <b>{l.type}</b>
                        </span>
                      )}
                    </li>
                  ))}
              </ul>
              <div className="row wrap">
                <button type="button" className="btn small" onClick={() => casse(noeud.id)}>
                  Ce qui en dépend
                </button>
                <button type="button" className="btn small" onClick={() => setDepuis(noeud.id)}>
                  Chemin jusqu'à…
                </button>
                {noeud.type === "machine" && (
                  <a className="btn small" href={`#/machine/${noeud.id}`}>
                    Fiche
                  </a>
                )}
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => void demander(`Explique le rôle de ${noeud.label} (${noeud.type} sur ${nom(noeud.machine)}) dans le cluster et ce qui en dépend.`)}
                >
                  ✳ Demander au Claude Graphe
                </button>
              </div>
            </>
          ) : (
            <p className="note">Clique un élément pour voir ses liens.</p>
          )}
        </section>
        <section className="bloc">
          <h2>Le graphe</h2>
          <dl className="kv">
            <dt>Éléments</dt>
            <dd>{g.noeuds.length}</dd>
            <dt>Liens</dt>
            <dd>{g.liens.length}</dd>
            <dt>Sources</dt>
            <dd>dernier relevé SSH, skills de l'équipe</dd>
          </dl>
          <p className="note">Les plus reliés</p>
          <div className="row wrap">
            {plusRelies.map(([id, d]) => (
              <button key={id} type="button" className="chip" onClick={() => cliquer(id)}>
                {nom(id)} · {d}
              </button>
            ))}
          </div>
          <p className="note">
            Les docs et configs du cluster entrent dans le graphe graphify que tient le Claude Graphe sur le serveur.
          </p>
          <button
            type="button"
            className="btn small"
            onClick={() => void demander("Mets à jour le graphe graphify du cluster (graphify update .) et dis-moi ce qui a changé.")}
          >
            Mettre à jour avec graphify
          </button>
        </section>
      </div>
    </div>
  );
}
