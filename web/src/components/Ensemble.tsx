import { useState } from "react";
import { api } from "../api";
import { hhmm, machineColor } from "../labels";
import { aTraiter, COULEUR_SANTE, duree, grouper, ilYa, sante, titreGroupe, type Sante } from "../sante";
import type { Alerte, Approval, EntreeJournal, EtatMachine, Machine, Session } from "../types";
import { ACTIVE } from "../types";
import { libelleAccord, StatutTache, useDemanderAClaude } from "./Console";
import { useToast } from "./bits";
import { useEquipe } from "./Equipe";
import { Spark, useMesures } from "./Graphes";

interface Supervision {
  machines: Machine[];
  etats: Record<string, EtatMachine>;
  alertes: Alerte[];
  onCreated: (s: Session) => void;
  onAlertes: () => void; // relire les alertes après une sourdine
}

function Barre({ pct, titre }: { pct: number | undefined; titre: string }) {
  if (pct === undefined) return <span className="note">–</span>;
  const c = pct >= 90 ? "var(--crit)" : pct >= 75 ? "var(--warn)" : "var(--ok)";
  return (
    <span className="bar" title={`${titre} ${pct} %`}>
      <i style={{ width: `${Math.min(100, pct)}%`, background: c }} />
      <span className="mono">{Math.round(pct)} %</span>
    </span>
  );
}

function BoutonsAlerte({ groupe, onCreated, onAlertes, machines }: { groupe: Alerte[] } & Omit<Supervision, "etats" | "alertes">) {
  const demander = useDemanderAClaude(machines, onCreated);
  const toast = useToast();
  const muette = groupe.every((a) => a.sourdine_jusqu_a);
  const sourdine = async (heures: number | null) => {
    try {
      await Promise.all(groupe.map((a) => (heures === null ? api.leverSourdine(a.id) : api.sourdine(a.id, heures))));
      onAlertes();
    } catch (e) {
      toast(String((e as Error).message));
    }
  };
  return (
    <span className="acts-h">
      <button type="button" className="btn small" onClick={() => void demander(groupe)}>
        Demander à Claude
      </button>
      {muette ? (
        <button type="button" className="btn small ghost" onClick={() => void sourdine(null)}>
          Réveiller
        </button>
      ) : (
        <button type="button" className="btn small ghost" onClick={() => void sourdine(24)}>
          Sourdine 24 h
        </button>
      )}
    </span>
  );
}

/** Une ligne par problème, façon Warp : pastille, titre, détail, machines touchées, heure, actions au survol. */
export function LigneAlerte(props: { groupe: Alerte[] } & Omit<Supervision, "etats" | "alertes">) {
  const { groupe, machines } = props;
  const [a] = groupe;
  if (!a) return null;
  const muette = groupe.every((x) => x.sourdine_jusqu_a);
  const depuis = groupe.map((x) => x.depuis).filter((d) => d !== null).sort()[0];
  return (
    <li className={`triage g-${a.gravite}${muette ? " muted" : ""}`}>
      <span className="sdot" style={{ background: a.gravite === "crit" ? "var(--crit)" : "var(--warn)" }} />
      <span className="t">
        <b>{titreGroupe(groupe)}</b>
        <small className="note">
          {a.detail}
          {muette && a.sourdine_jusqu_a ? ` · en sourdine jusqu'à ${hhmm(a.sourdine_jusqu_a)}` : ""}
        </small>
      </span>
      <span className="ici">
        {groupe.map((x) => (
          <a key={x.id} className="mach" href={`#/machine/${x.machine_id}`}>
            {machines.find((m) => m.id === x.machine_id)?.name ?? x.machine_id}
          </a>
        ))}
      </span>
      <span className="quand" title={depuis ? `depuis ${hhmm(depuis)}` : undefined}>
        {depuis ? hhmm(depuis) : ""}
      </span>
      <BoutonsAlerte {...props} />
    </li>
  );
}

/** Une valeur en % avec sa mini-courbe de la dernière heure (Beszel). */
function Courbe({ valeurs, pct, couleur, titre }: { valeurs: number[]; pct: number | undefined; couleur: string; titre: string }) {
  if (pct === undefined) return <span className="note">–</span>;
  const c = pct >= 90 ? "var(--crit)" : pct >= 75 ? "var(--warn)" : couleur;
  return (
    <span className="cell-spark" title={`${titre} ${Math.round(pct)} % (dernière heure)`}>
      <Spark valeurs={valeurs} couleur={c} />
      <span className="mono">{Math.round(pct)} %</span>
    </span>
  );
}

// shortcut: une lecture des mesures par machine et par relevé ; à regrouper côté serveur au-delà de quelques dizaines de machines.
function LigneMachine({ m, etat: e, sante: sa }: { m: Machine; etat: EtatMachine | undefined; sante: Sante }) {
  const mesures = useMesures(m.id, "1h", e?.lu_le);
  const s = e?.systeme;
  const ok = e?.joignable === true;
  return (
    <tr>
      <td>
        <span className="sdot" style={{ background: COULEUR_SANTE[sa], display: "inline-block", marginRight: 8 }} />
        <a href={`#/machine/${m.id}`}>
          <b>{m.name}</b>
        </a>
        {e && !ok && <small className="note"> · injoignable</small>}
      </td>
      <td>
        <Courbe titre="CPU" pct={ok ? s?.cpu : undefined} valeurs={mesures.map((x) => x.cpu)} couleur="var(--g-cpu)" />
      </td>
      <td>
        <Courbe titre="Mémoire" pct={ok ? s?.ram : undefined} valeurs={mesures.map((x) => x.ram)} couleur="var(--g-ram)" />
      </td>
      <td>
        <Barre pct={s && ok ? Math.max(0, ...s.disques.map((d) => d.pourcent)) : undefined} titre="Disque" />
      </td>
      <td className="mono">{s ? duree(s.uptime_s) : "–"}</td>
      <td className="note">{ilYa(e?.lu_le)}</td>
    </tr>
  );
}

export function Ensemble({
  machines,
  sessions,
  etats,
  alertes,
  journal,
  accords,
  onCreated,
  onAlertes,
  onValider,
}: Supervision & {
  sessions: Session[];
  journal: EntreeJournal[];
  accords: Approval[];
  onValider: () => void;
}) {
  const serveurs = machines.filter((m) => m.kind === "serveur");
  const supervisees = machines.filter((m) => m.role !== "contact" && m.ssh_target);
  const joignables = supervisees.filter((m) => etats[m.id]?.joignable).length;
  const actives = alertes.filter((a) => !a.sourdine_jusqu_a);
  const liste = aTraiter(alertes, accords, journal).slice(0, 12);
  const props = { machines, onCreated, onAlertes };
  const [equipe] = useEquipe();
  return (
    <div className="pad">
      <div className="head" style={{ padding: 0, border: 0 }}>
        <div>
          <h1>Vue d'ensemble</h1>
          <p>Tes clusters, ce qui demande ton attention et ce que fait Claude.</p>
        </div>
      </div>
      <div className="stats">
        <a className="stat" href="#/machines">
          <b>
            {joignables}/{supervisees.length}
          </b>
          <span>machines joignables</span>
        </a>
        <a className="stat" href="#/alertes">
          <b style={{ color: actives.some((a) => a.gravite === "crit") ? "var(--crit)" : undefined }}>{actives.length}</b>
          <span>alertes actives</span>
        </a>
        <button type="button" className="stat" onClick={onValider}>
          <b style={{ color: accords.length ? "var(--warn)" : undefined }}>{accords.length}</b>
          <span>demandes à valider</span>
        </button>
        <a className="stat" href="#/arbre">
          <b>{sessions.filter((s) => ACTIVE.has(s.status)).length}</b>
          <span>sessions Claude actives</span>
        </a>
      </div>

      <section className="bloc">
        <h2>À traiter maintenant</h2>
        {liste.length === 0 ? (
          <p className="note">Rien d'urgent : aucune alerte, aucune demande en attente, aucune action en échec.</p>
        ) : (
          <ul className="triages">
            {liste.map((x) =>
              x.genre === "alerte" ? (
                <LigneAlerte key={`a-${x.alertes.map((a) => a.id).join()}`} groupe={x.alertes} {...props} />
              ) : x.genre === "accord" ? (
                <li key={`d-${x.approval.id}`} className="triage g-warn">
                  <span className="sdot pulse" style={{ background: "var(--warn)" }} />
                  <span className="t">
                    <b>Claude demande ton accord</b>
                    <small className="note mono">{libelleAccord(x.approval)}</small>
                  </span>
                  <button type="button" className="btn small primary" onClick={onValider}>
                    Voir et répondre
                  </button>
                </li>
              ) : (
                <li key={`j-${x.entree.id}`} className="triage g-crit">
                  <span className="sdot" style={{ background: "var(--crit)" }} />
                  <span className="t">
                    <b>Échec : {x.entree.action}</b>
                    <small className="note">
                      {machines.find((m) => m.id === x.entree.machine_id)?.name} · {hhmm(x.entree.ts)}
                    </small>
                  </span>
                  <a className="btn small" href="#/journal">
                    Voir la sortie
                  </a>
                </li>
              ),
            )}
          </ul>
        )}
      </section>

      {supervisees.length === 0 && (
        <p className="empty">
          Aucun serveur pour l'instant. <a href="#/machines">Ajoute une machine</a> pour la voir ici.
        </p>
      )}
      {[...serveurs, null].map((srv) => {
        // Les machines hors cluster (relais sans serveur) sont groupées à la fin.
        const membres = srv
          ? [srv, ...machines.filter((m) => m.parent_id === srv.id)]
          : supervisees.filter((m) => m.kind !== "serveur" && !machines.some((x) => x.id === m.parent_id));
        if (membres.length === 0) return null;
        return (
          <section key={srv?.id ?? "-"} className="bloc">
            {srv ? (
              <div className="cluster-h2">
                <h2>
                  <span className="mdot" style={{ background: machineColor(machines, srv.id) }} />
                  <a href={`#/env/${srv.id}`}>{srv.name}</a>
                  <small className="note"> · {membres.length - 1} nœuds</small>
                </h2>
                <a className="btn small ghost" href={`#/env/${srv.id}`}>
                  Ouvrir le cluster
                </a>
              </div>
            ) : (
              <h2>Hors cluster</h2>
            )}
            {srv && equipe.some((m) => m.serveur_id === srv.id) && (
              <div className="row equipe-mini" aria-label={`Équipe Claude de ${srv.name}`}>
                <small className="note">Équipe Claude :</small>
                {equipe
                  .filter((m) => m.serveur_id === srv.id)
                  .map((m) => {
                    const s = sessions.find((x) => x.id === m.session_id && x.status !== "done");
                    return (
                      <a key={m.domaine} className="chip" href={s ? `#/session/${s.id}` : `#/env/${srv.id}`}>
                        <span className="sdot" style={{ background: s ? (ACTIVE.has(s.status) ? "var(--run)" : "var(--idle)") : "var(--line)" }} />
                        {m.titre}
                      </a>
                    );
                  })}
              </div>
            )}
            <table className="mtable">
              <thead>
                <tr>
                  <th>Machine</th>
                  <th>CPU</th>
                  <th>Mémoire</th>
                  <th>Disque</th>
                  <th>Allumée depuis</th>
                  <th>Relevé</th>
                </tr>
              </thead>
              <tbody>
                {membres.map((m) => (
                  <LigneMachine key={m.id} m={m} etat={etats[m.id]} sante={sante(m.id, etats, alertes)} />
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}

export function AlertesView({ alertes, ...props }: Omit<Supervision, "etats">) {
  const actives = alertes.filter((a) => !a.sourdine_jusqu_a);
  const muettes = alertes.filter((a) => a.sourdine_jusqu_a);
  return (
    <div className="pad">
      <div>
        <h1>Alertes</h1>
        <p className="note">
          Tirées du dernier relevé de chaque machine : injoignable, service en échec, disque plein, mises à jour de
          sécurité, redémarrage requis.
        </p>
      </div>
      {alertes.length === 0 && <p className="empty">Aucune alerte.</p>}
      {actives.length > 0 && (
        <ul className="triages">
          {grouper(actives).map((g) => (
            <LigneAlerte key={g.map((a) => a.id).join()} groupe={g} {...props} />
          ))}
        </ul>
      )}
      {muettes.length > 0 && (
        <section className="bloc">
          <h2>En sourdine</h2>
          <ul className="triages">
            {grouper(muettes).map((g) => (
              <LigneAlerte key={g.map((a) => a.id).join()} groupe={g} {...props} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function JournalView({ journal, machines }: { journal: EntreeJournal[]; machines: Machine[] }) {
  const [filtre, setFiltre] = useState("");
  const [ouvert, setOuvert] = useState<number | null>(null);
  const liste = filtre ? journal.filter((e) => e.machine_id === filtre) : journal;
  const nom = (id: string) => machines.find((m) => m.id === id)?.name ?? id;
  return (
    <div className="pad">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <h1>Journal des actions</h1>
          <p className="note">Chaque action lancée sur une machine, qui l'a lancée et ce qu'elle a répondu.</p>
        </div>
        <select value={filtre} onChange={(e) => setFiltre(e.target.value)} aria-label="Machine">
          <option value="">Toutes les machines</option>
          {machines
            .filter((m) => m.role !== "contact")
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
        </select>
      </div>
      {liste.length === 0 && <p className="empty">Aucune action.</p>}
      <table className="tasks">
        <tbody>
          {liste.map((e) => (
            <tr key={e.id} onClick={() => setOuvert(ouvert === e.id ? null : e.id)} className={ouvert === e.id ? "sel" : undefined}>
              <td className="mono">{hhmm(e.ts)}</td>
              <td>
                {e.action}
                {ouvert === e.id && <pre className="logs">{e.sortie || "(pas de sortie)"}</pre>}
              </td>
              <td className="mono">{nom(e.machine_id)}</td>
              <td className="mono">{e.qui}</td>
              <td>
                <StatutTache statut={e.statut} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
