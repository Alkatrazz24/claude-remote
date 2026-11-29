import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { hhmm } from "../labels";
import { COULEUR_SANTE, duree, ilYa, octets, sante } from "../sante";
import type { Alerte, EntreeJournal, EtatMachine, Machine, Mesure, Session } from "../types";
import { ACTIVE } from "../types";
import { BoutonsService, Confirmer, useAction } from "./Actions";
import { StatutTache } from "./Console";
import { LigneAlerte } from "./Ensemble";
import { FicheDoc } from "./FicheDoc";
import { Pill, useToast } from "./bits";

type Periode = "1h" | "24h" | "7j";
const SERIES: { cle: "cpu" | "ram" | "disque"; label: string; couleur: string }[] = [
  { cle: "cpu", label: "CPU", couleur: "var(--m1)" },
  { cle: "ram", label: "Mémoire", couleur: "var(--m2)" },
  { cle: "disque", label: "Disque", couleur: "var(--m3)" },
];

/** L'historique d'une machine : CPU, mémoire et disque en %, avec la valeur sous la souris. */
export function Historique({ mesures }: { mesures: Mesure[] }) {
  const [survol, setSurvol] = useState<number | null>(null);
  const L = 600;
  const H = 120;
  if (mesures.length < 2) return <p className="note">Pas encore assez de relevés (un par minute).</p>;
  const x = (i: number) => (i / (mesures.length - 1)) * L;
  const y = (v: number) => H - (Math.min(100, Math.max(0, v)) / 100) * H;
  const m = survol === null ? null : mesures[survol];
  return (
    <div className="histo">
      <svg
        viewBox={`0 0 ${L} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Historique CPU, mémoire et disque"
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setSurvol(Math.round(((e.clientX - r.left) / r.width) * (mesures.length - 1)));
        }}
        onMouseLeave={() => setSurvol(null)}
      >
        {[25, 50, 75].map((v) => (
          <line key={v} x1={0} x2={L} y1={y(v)} y2={y(v)} className="grid-l" />
        ))}
        {SERIES.map((s) => (
          <polyline
            key={s.cle}
            fill="none"
            stroke={s.couleur}
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
            points={mesures.map((p, i) => `${x(i)},${y(p[s.cle])}`).join(" ")}
          />
        ))}
        {survol !== null && <line x1={x(survol)} x2={x(survol)} y1={0} y2={H} className="curseur" />}
      </svg>
      <div className="legend">
        {SERIES.map((s) => (
          <span key={s.cle}>
            <span className="mdot" style={{ background: s.couleur, display: "inline-block", marginRight: 6 }} />
            {s.label} {m ? <b className="mono">{Math.round(m[s.cle])} %</b> : null}
          </span>
        ))}
        <span className="mono">{m ? hhmm(m.ts) : `${hhmm(mesures[0]?.ts)} → ${hhmm(mesures[mesures.length - 1]?.ts)}`}</span>
      </div>
    </div>
  );
}

function Journaux({ machineId, unite }: { machineId: string; unite: string }) {
  const [u, setU] = useState(unite);
  const [sortie, setSortie] = useState<string | null>(null);
  const [lecture, setLecture] = useState(false);
  const lire = async (nom: string) => {
    setLecture(true);
    try {
      setSortie((await api.journaux(machineId, nom || undefined, 200)).sortie);
    } catch (e) {
      setSortie(`Lecture impossible : ${(e as Error).message}`);
    } finally {
      setLecture(false);
    }
  };
  useEffect(() => {
    if (unite) void lire(unite);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machineId, unite]);
  return (
    <section className="bloc" id="journaux">
      <h2>Journaux</h2>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void lire(u);
        }}
      >
        <input value={u} onChange={(e) => setU(e.target.value)} placeholder="service (vide : toute la machine)" aria-label="Service" />
        <button className="btn small" disabled={lecture}>
          {lecture ? "Lecture…" : "Lire les 200 dernières lignes"}
        </button>
      </form>
      {sortie !== null && <pre className="logs">{sortie || "(vide)"}</pre>}
    </section>
  );
}

export function MachineView({
  machine,
  machines,
  sessions,
  etat,
  etats,
  alertes,
  journal,
  unite,
  onglet = "supervision",
  onCreated,
  onAlertes,
}: {
  machine: Machine;
  machines: Machine[];
  sessions: Session[];
  etat: EtatMachine | undefined;
  etats: Record<string, EtatMachine>;
  alertes: Alerte[];
  journal: EntreeJournal[];
  unite: string;
  onglet?: "supervision" | "documentation";
  onCreated: (s: Session) => void;
  onAlertes: () => void;
}) {
  const [periode, setPeriode] = useState<Periode>("1h");
  const [mesures, setMesures] = useState<Mesure[]>([]);
  const [heure, setHeure] = useState("03:00");
  const agir = useAction();
  const toast = useToast();
  const s = etat?.systeme;
  const lu = etat?.lu_le;
  useEffect(() => {
    let vivant = true;
    api.mesures(machine.id, periode).then(
      (m) => vivant && setMesures(m),
      () => vivant && setMesures([]),
    );
    return () => {
      vivant = false;
    };
  }, [machine.id, periode, lu]); // relu à chaque nouveau relevé
  const sesAlertes = alertes.filter((a) => a.machine_id === machine.id);
  const sesActions = journal.filter((e) => e.machine_id === machine.id).slice(0, 10);
  const sesSessions = sessions.filter((x) => x.machine_id === machine.id || x.runs_on === machine.id);
  const secu = useMemo(() => s?.mises_a_jour.filter((u) => u.securite) ?? [], [s]);
  const parent = machines.find((m) => m.id === machine.parent_id);
  const etatSante = sante(machine.id, etats, alertes);

  if (machine.role === "contact")
    return (
      <div className="pad">
        <h1>{machine.name}</h1>
        <p className="note">Le poste (nœud de contact) n'est pas relevé par SSH : sa fiche se limite à ses sessions.</p>
      </div>
    );

  return (
    <div className="pad">
      <div className="head" style={{ padding: 0, border: 0 }}>
        <div>
          <h1>
            <span className="sdot" style={{ background: COULEUR_SANTE[etatSante], display: "inline-block", marginRight: 8 }} />
            {machine.name}
          </h1>
          <p>
            {s ? `${s.os} · noyau ${s.noyau} · ${s.coeurs} cœurs · allumée depuis ${duree(s.uptime_s)}` : "Pas encore relevée."}
            {parent && (
              <>
                {" "}
                · nœud de <a href={`#/env/${parent.id}`}>{parent.name}</a>
              </>
            )}
          </p>
          <p className="note">
            {etat && !etat.joignable ? `Injoignable : ${etat.erreur ?? ""} · ` : ""}
            Relevé {ilYa(lu)}
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={() => void api.systeme(machine.id).catch((e: Error) => toast(e.message))}>
            Relire
          </button>
          <a className="btn" href={`#/terminal/${machine.id}`}>
            Terminal
          </a>
          <a className="btn primary" href="#/nouvelle">
            Session Claude
          </a>
        </div>
      </div>

      <nav className="tabs" aria-label="Fiche">
        <a href={`#/machine/${machine.id}`} aria-current={onglet === "supervision" ? "page" : undefined}>
          Supervision
        </a>
        <a href={`#/machine/${machine.id}/documentation`} aria-current={onglet === "documentation" ? "page" : undefined}>
          Graphe et documentation
        </a>
      </nav>

      {onglet === "documentation" ? (
        <FicheDoc machine={machine} machines={machines} etats={etats} onCreated={onCreated} />
      ) : (
        <>
          {s && (
            <div className="stats">
              <div className="stat">
                <b>{Math.round(s.cpu)} %</b>
                <span>CPU · charge {s.charge.map((c) => c.toFixed(2)).join(" ")}</span>
              </div>
              <div className="stat">
                <b>{Math.round(s.ram)} %</b>
                <span>
                  mémoire · {octets(s.memoire_dispo_ko * 1024)} libres sur {octets(s.memoire_totale_ko * 1024)}
                </span>
              </div>
              <div className="stat">
                <b>{Math.max(0, ...s.disques.map((d) => d.pourcent))} %</b>
                <span>disque le plus plein</span>
              </div>
              <div className="stat">
                <b style={{ color: secu.length ? "var(--warn)" : undefined }}>{s.mises_a_jour.length}</b>
                <span>
                  mises à jour, dont {secu.length} de sécurité{s.redemarrage_requis ? " · redémarrage requis" : ""}
                </span>
              </div>
            </div>
          )}

          {sesAlertes.length > 0 && (
            <ul className="triages">
              {sesAlertes.map((a) => (
                <LigneAlerte key={a.id} a={a} machines={machines} onCreated={onCreated} onAlertes={onAlertes} />
              ))}
            </ul>
          )}

          <section className="bloc">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2>Historique</h2>
              <span className="row" role="group" aria-label="Période">
                {(["1h", "24h", "7j"] as const).map((p) => (
                  <button key={p} type="button" className={`btn small${p === periode ? " primary" : ""}`} onClick={() => setPeriode(p)}>
                    {p}
                  </button>
                ))}
              </span>
            </div>
            <Historique mesures={mesures} />
          </section>

          {s && s.gpus.length > 0 && (
            <section className="bloc">
              <h2>GPU</h2>
              <table className="mtable">
                <tbody>
                  {s.gpus.map((g) => (
                    <tr key={g.index}>
                      <td className="mono">#{g.index}</td>
                      <td>{g.nom}</td>
                      <td>{g.utilisation} % utilisé</td>
                      <td>
                        {octets(g.memoire_utilisee_mio * 1048576)} / {octets(g.memoire_totale_mio * 1048576)}
                      </td>
                      <td>{g.temperature === null ? "–" : `${g.temperature} °C`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {s && (
            <div className="cols2">
              <section className="bloc">
                <h2>Disques</h2>
                <table className="mtable">
                  <tbody>
                    {s.disques.map((d) => (
                      <tr key={d.point}>
                        <td className="mono">{d.point}</td>
                        <td className="note">{d.type}</td>
                        <td style={{ color: d.pourcent >= 85 ? "var(--crit)" : undefined }}>{d.pourcent} %</td>
                        <td className="note">{octets((d.taille_ko - d.utilise_ko) * 1024)} libres</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              <section className="bloc">
                <h2>Réseau</h2>
                <table className="mtable">
                  <tbody>
                    {s.interfaces.map((i) => (
                      <tr key={i.nom}>
                        <td className="mono">{i.nom}</td>
                        <td>
                          <span className={`pill ${i.etat === "up" ? "s-done" : "s-pause"}`}>{i.etat}</span>
                        </td>
                        <td className="mono">{i.adresses.join(", ") || "–"}</td>
                        <td className="note">{i.vitesse_mbs ? `${i.vitesse_mbs} Mb/s` : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="note mono">Ports : {s.ports.map((p) => `${p.adresse}${p.processus ? ` (${p.processus})` : ""}`).join(", ") || "aucun"}</p>
              </section>
            </div>
          )}

          {s && (
            <section className="bloc">
              <h2>Maintenance</h2>
              {s.en_echec.length > 0 && (
                <ul className="checks">
                  {s.en_echec.map((u) => (
                    <li key={u}>
                      <span className="sdot" style={{ background: "var(--crit)" }} />
                      <b className="mono">{u}</b> en échec
                      <BoutonsService machineId={machine.id} nom={u} actif="failed" />
                    </li>
                  ))}
                </ul>
              )}
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  disabled={secu.length === 0}
                  onClick={() => void agir(() => api.misesAJour(machine.id, true))}
                >
                  Installer les {secu.length} mises à jour de sécurité
                </button>
                <Confirmer className="btn" confirmer="Confirmer : tout mettre à jour" onConfirm={() => void agir(() => api.misesAJour(machine.id, false))}>
                  Tout mettre à jour ({s.mises_a_jour.length})
                </Confirmer>
                <Confirmer className="btn" confirmer="Confirmer : redémarrer maintenant" onConfirm={() => void agir(() => api.redemarrer(machine.id))}>
                  Redémarrer maintenant
                </Confirmer>
                <span className="row">
                  <input type="time" value={heure} onChange={(e) => setHeure(e.target.value)} aria-label="Heure du redémarrage" />
                  <button type="button" className="btn" onClick={() => void agir(() => api.redemarrer(machine.id, heure))}>
                    Redémarrer à {heure}
                  </button>
                </span>
              </div>
              {s.mises_a_jour.length > 0 && (
                <details>
                  <summary className="note">Paquets à mettre à jour</summary>
                  <p className="mono note">
                    {s.mises_a_jour.map((u) => `${u.paquet} ${u.version}${u.securite ? " (sécurité)" : ""}`).join(" · ")}
                  </p>
                </details>
              )}
            </section>
          )}

          <Journaux machineId={machine.id} unite={unite} />

          <div className="cols2">
            <section className="bloc">
              <h2>Claude sur cette machine</h2>
              {sesSessions.length === 0 && <p className="note">Aucune session.</p>}
              <ul className="checks">
                {sesSessions.slice(0, 8).map((x) => (
                  <li key={x.id}>
                    <a href={`#/session/${x.id}`}>{x.title}</a> <Pill status={x.status} />
                    {ACTIVE.has(x.status) && <small className="note"> · active</small>}
                  </li>
                ))}
              </ul>
            </section>
            <section className="bloc">
              <h2>Dernières actions</h2>
              {sesActions.length === 0 && <p className="note">Aucune action.</p>}
              <table className="tasks">
                <tbody>
                  {sesActions.map((e) => (
                    <tr key={e.id}>
                      <td className="mono">{hhmm(e.ts)}</td>
                      <td>{e.action}</td>
                      <td>
                        <StatutTache statut={e.statut} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>

          {s && Object.keys(s.logiciels).length > 0 && (
            <p className="note mono">
              {Object.entries(s.logiciels)
                .map(([n, v]) => `${n} ${v}`)
                .join(" · ")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
