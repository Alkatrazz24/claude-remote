import { api } from "../api";
import { COULEUR_SANTE, duree, octets, sante } from "../sante";
import type { Alerte, EtatMachine, Machine } from "../types";
import { Confirmer, useAction } from "./Actions";

/* Les onglets d'un cluster tirés du relevé des machines : tableau de bord, réseau, logiciels. */

interface Props {
  membres: Machine[];
  etats: Record<string, EtatMachine>;
  alertes: Alerte[];
}

/** Couleur d'une case de la carte de chaleur, du calme (vert pâle) au plein (rouge). */
export function chaleur(pct: number | undefined): string {
  if (pct === undefined) return "var(--panel-2)";
  if (pct >= 90) return "var(--crit)";
  if (pct >= 75) return "var(--warn)";
  return `color-mix(in srgb, var(--ok) ${Math.round(15 + pct)}%, var(--panel))`;
}

function Case({ pct, titre }: { pct: number | undefined; titre: string }) {
  return (
    <td className="heat" title={pct === undefined ? `${titre} : inconnu` : `${titre} : ${Math.round(pct)} %`}>
      <span style={{ background: chaleur(pct) }}>{pct === undefined ? "–" : Math.round(pct)}</span>
    </td>
  );
}

export function TableauTab({ membres, etats, alertes }: Props) {
  const lus = membres.map((m) => etats[m.id]?.systeme).filter((s) => s !== undefined && s !== null);
  const coeurs = lus.reduce((n, s) => n + s.coeurs, 0);
  const memoire = lus.reduce((n, s) => n + s.memoire_totale_ko, 0);
  const gpus = lus.reduce((n, s) => n + s.gpus.length, 0);
  const cpuMoyen = lus.length ? lus.reduce((n, s) => n + s.cpu * s.coeurs, 0) / Math.max(1, coeurs) : 0;
  const actives = alertes.filter((a) => !a.sourdine_jusqu_a && membres.some((m) => m.id === a.machine_id));
  return (
    <>
      <div className="stats">
        <div className="stat">
          <b>{Math.round(cpuMoyen)} %</b>
          <span>CPU du cluster · {coeurs} cœurs</span>
        </div>
        <div className="stat">
          <b>{octets(memoire * 1024)}</b>
          <span>de mémoire</span>
        </div>
        <div className="stat">
          <b>{gpus}</b>
          <span>GPU</span>
        </div>
        <a className="stat" href="#/alertes">
          <b style={{ color: actives.length ? "var(--warn)" : undefined }}>{actives.length}</b>
          <span>alertes actives</span>
        </a>
      </div>
      <section className="bloc">
        <h2>Carte de chaleur</h2>
        <p className="note">Une ligne par machine ; clique pour ouvrir sa fiche.</p>
        <div className="tbl">
          <table className="mtable heatmap">
            <thead>
              <tr>
                <th>Machine</th>
                <th>CPU</th>
                <th>Mémoire</th>
                <th>Disque</th>
                <th>GPU</th>
                <th>Charge</th>
                <th>Allumée depuis</th>
              </tr>
            </thead>
            <tbody>
              {membres.map((m) => {
                const e = etats[m.id];
                const s = e?.joignable ? e.systeme : null;
                const gpu = s?.gpus.length ? s.gpus.reduce((n, g) => n + g.utilisation, 0) / s.gpus.length : undefined;
                return (
                  <tr key={m.id} onClick={() => (location.hash = `#/machine/${m.id}`)}>
                    <td>
                      <span className="sdot" style={{ background: COULEUR_SANTE[sante(m.id, etats, alertes)], display: "inline-block", marginRight: 6 }} />
                      <a href={`#/machine/${m.id}`}>{m.name}</a>
                      {e && !e.joignable && <small className="note"> · injoignable</small>}
                    </td>
                    <Case pct={s?.cpu} titre="CPU" />
                    <Case pct={s?.ram} titre="Mémoire" />
                    <Case pct={s ? Math.max(0, ...s.disques.map((d) => d.pourcent)) : undefined} titre="Disque" />
                    <Case pct={gpu} titre="GPU" />
                    <td className="mono">{s ? s.charge[0]?.toFixed(2) : "–"}</td>
                    <td className="mono">{s ? duree(s.uptime_s) : "–"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export function ReseauTab({ membres, etats }: Props) {
  // Un même port ouvert sur plusieurs machines (ex. 22) : regroupé pour voir d'un coup ce qui écoute où.
  const ports = new Map<string, Set<string>>();
  for (const m of membres)
    for (const p of etats[m.id]?.systeme?.ports ?? []) {
      const port = p.adresse.slice(p.adresse.lastIndexOf(":") + 1);
      const cle = `${port}${p.processus ? ` · ${p.processus}` : ""}`;
      ports.set(cle, (ports.get(cle) ?? new Set()).add(m.name));
    }
  return (
    <>
      <section className="bloc">
        <h2>Interfaces</h2>
        <div className="tbl">
          <table className="mtable">
            <thead>
              <tr>
                <th>Machine</th>
                <th>Interface</th>
                <th>État</th>
                <th>Adresses</th>
                <th>Vitesse</th>
                <th>Reçu / envoyé</th>
              </tr>
            </thead>
            <tbody>
              {membres.flatMap((m) =>
                (etats[m.id]?.systeme?.interfaces ?? []).map((i) => (
                  <tr key={`${m.id}:${i.nom}`}>
                    <td>
                      <a href={`#/machine/${m.id}`}>{m.name}</a>
                    </td>
                    <td className="mono">{i.nom}</td>
                    <td>
                      <span className={`pill ${i.etat === "up" ? "s-done" : i.etat === "down" ? "s-err" : "s-pause"}`}>{i.etat}</span>
                    </td>
                    <td className="mono">{i.adresses.join(", ") || "–"}</td>
                    <td className="mono">{i.vitesse_mbs ? `${i.vitesse_mbs} Mb/s` : "–"}</td>
                    <td className="mono">
                      {octets(i.rx_octets)} / {octets(i.tx_octets)}
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </section>
      <section className="bloc">
        <h2>Ports en écoute</h2>
        <ul className="checks">
          {[...ports].sort(([a], [b]) => parseInt(a) - parseInt(b)).map(([p, ou]) => (
            <li key={p}>
              <b className="mono">{p}</b>
              <span className="note">{[...ou].join(", ")}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** Logiciels × machines : les versions qui diffèrent d'une machine à l'autre ressortent. */
export function LogicielsTab({ membres, etats }: Props) {
  const agir = useAction();
  const noms = [...new Set(membres.flatMap((m) => Object.keys(etats[m.id]?.systeme?.logiciels ?? {})))].sort();
  return (
    <>
      <section className="bloc">
        <h2>Versions</h2>
        <p className="note">Une version en couleur n'est pas la même partout dans le cluster.</p>
        <div className="tbl">
          <table className="mtable">
            <thead>
              <tr>
                <th>Logiciel</th>
                {membres.map((m) => (
                  <th key={m.id}>{m.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {noms.map((n) => {
                const versions = membres.map((m) => etats[m.id]?.systeme?.logiciels[n]);
                const differe = new Set(versions.filter(Boolean)).size > 1;
                return (
                  <tr key={n}>
                    <td className="mono">{n}</td>
                    {versions.map((v, i) => (
                      <td key={membres[i]!.id} className="mono" style={differe && v ? { color: "var(--warn)", fontWeight: 600 } : undefined}>
                        {v ?? "–"}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="bloc">
        <h2>Mises à jour en attente</h2>
        <table className="mtable">
          <tbody>
            {membres.map((m) => {
              const s = etats[m.id]?.systeme;
              if (!s) return null;
              const secu = s.mises_a_jour.filter((u) => u.securite).length;
              return (
                <tr key={m.id}>
                  <td>
                    <a href={`#/machine/${m.id}`}>{m.name}</a>
                  </td>
                  <td>
                    {s.mises_a_jour.length} paquets
                    {secu > 0 && <b style={{ color: "var(--warn)" }}> · {secu} de sécurité</b>}
                    {s.redemarrage_requis && <span className="note"> · redémarrage requis</span>}
                  </td>
                  <td>
                    <span className="row acts">
                      <button type="button" className="btn small" disabled={!secu} onClick={() => void agir(() => api.misesAJour(m.id, true))}>
                        Sécurité
                      </button>
                      <Confirmer onConfirm={() => void agir(() => api.misesAJour(m.id, false))} confirmer="Confirmer : tout">
                        Tout
                      </Confirmer>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </>
  );
}
