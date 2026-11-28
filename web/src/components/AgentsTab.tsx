import { useEffect, useState } from "react";
import { api } from "../api";
import { machineColor } from "../labels";
import type { AgentCommun, Machine, ResultatInstallation, Session } from "../types";
import { useToast } from "./bits";

const COMMUN = "commun";

interface Props {
  machines: Machine[];
  onCreated: (s: Session) => void;
}

/** Agents communs et leurs variantes : sur un serveur, l'agent commun plus les indications propres à ce serveur. */
export function AgentsTab({ machines, onCreated }: Props) {
  const toast = useToast();
  const [agents, setAgents] = useState<AgentCommun[] | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [version, setVersion] = useState(COMMUN);
  const [texte, setTexte] = useState("");
  const [noeuds, setNoeuds] = useState(false);
  const [demande, setDemande] = useState("");
  const [resultats, setResultats] = useState<ResultatInstallation[] | null>(null);
  const serveurs = machines.filter((m) => m.role === "contact" || m.kind === "serveur");

  const recharger = () =>
    api.agents().then(
      (a) => {
        setAgents(a);
        setErreur(null);
        setSel((s) => s ?? a[0]?.nom ?? null);
      },
      (e: Error) => setErreur(e.message),
    );
  useEffect(() => {
    void recharger();
  }, []);

  const agent = agents?.find((a) => a.nom === sel);
  const variante = agent?.variantes.find((v) => v.serveur === version);
  // Le texte édité suit l'agent et la version choisis.
  useEffect(() => {
    setTexte(version === COMMUN ? (agent?.contenu ?? "") : (variante?.consignes ?? ""));
    setNoeuds(variante?.noeuds ?? false);
  }, [agent, version, variante]);
  useEffect(() => setResultats(null), [sel, version]);

  async function agir(action: () => Promise<ResultatInstallation[] | unknown>, ok: string) {
    try {
      const r = await action();
      if (Array.isArray(r)) setResultats(r as ResultatInstallation[]);
      toast(ok);
      await recharger();
    } catch (e) {
      toast((e as Error).message);
    }
  }

  if (erreur) return <p className="mnote err">{erreur}</p>;
  if (!agents) return <p className="empty">Lecture des agents…</p>;
  if (agents.length === 0)
    return (
      <p className="empty">
        Aucun agent commun pour l'instant : ajoute un agent au <a href="#/catalogue/banque">catalogue</a> (écrit ici ou importé d'une machine), puis
        donne-lui des variantes par serveur.
      </p>
    );

  const nomDe = (id: string) => machines.find((m) => m.id === id)?.name ?? id;
  const titre = agent && (version === COMMUN ? agent.nom : `${agent.nom} · ${nomDe(version)}`);
  return (
    <div className="agents">
      <nav className="ag-list" aria-label="Agents">
        {agents.map((a) => (
          <button key={a.nom} type="button" className={`ag-item${a.nom === sel ? " on" : ""}`} aria-pressed={a.nom === sel} onClick={() => setSel(a.nom)}>
            <b className="mono">{a.nom}</b>
            <small>{a.description || "sans description"}</small>
            <span className="row small">
              {a.variantes.length === 0 && <span className="note">aucune variante</span>}
              {a.variantes.map((v) => (
                <span key={v.serveur} className="ovb" style={{ ["--c" as string]: machineColor(machines, v.serveur) }}>
                  {a.nom} · {nomDe(v.serveur)}
                </span>
              ))}
            </span>
          </button>
        ))}
      </nav>
      {agent && (
        <section className="ag-edit" aria-label={`Agent ${titre}`}>
          <p className="note">{version === COMMUN ? "Agent commun · base de toutes les variantes" : variante ? `Variante pour ${nomDe(version)} · hérite de « ${agent.nom} »` : `Pas encore de variante pour ${nomDe(version)}`}</p>
          <h2 className="mono">{titre}</h2>
          <div className="row" role="group" aria-label="Version">
            {[COMMUN, ...serveurs.map((m) => m.id)].map((id) => {
              const existe = id === COMMUN || agent.variantes.some((v) => v.serveur === id);
              return (
                <button key={id} type="button" className={`fchip${existe ? "" : " ghost"}`} aria-pressed={version === id} onClick={() => setVersion(id)}>
                  {id === COMMUN ? "Commun" : `${agent.nom} · ${nomDe(id)}`}
                  {existe ? "" : " +"}
                </button>
              );
            })}
          </div>

          {version === COMMUN ? (
            <>
              <label className="field">
                Fichier de l'agent (commun à tous les serveurs)
                <textarea rows={14} className="mono" value={texte} onChange={(e) => setTexte(e.target.value)} />
              </label>
              <div className="acts start">
                <button className="btn primary" type="button" onClick={() => void agir(() => api.saveCatalogue("agents", agent.nom, texte), `${agent.nom} enregistré`)}>
                  Enregistrer
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={agent.variantes.length === 0}
                  onClick={() => void agir(() => api.appliquerAgent(agent.nom), "Variantes reposées sur leurs serveurs")}
                >
                  Reposer les {agent.variantes.length} variante{agent.variantes.length > 1 ? "s" : ""}
                </button>
              </div>
              <p className="note">
                Enregistrer change le catalogue ; « Reposer » met à jour chaque serveur qui a une variante. Pour un serveur sans variante, installe l'agent
                depuis le catalogue.
              </p>
            </>
          ) : (
            <>
              <details className="herite">
                <summary>Partie commune, héritée de « {agent.nom} »</summary>
                <pre className="mono">{agent.contenu}</pre>
              </details>
              <label className="field">
                Indications propres à {nomDe(version)}
                <textarea
                  rows={8}
                  value={texte}
                  onChange={(e) => setTexte(e.target.value)}
                  placeholder={`Ex. : le plan d'adressage de ${nomDe(version)}, ses machines, ce qu'il ne faut jamais toucher.`}
                />
              </label>
              <label className="row small">
                <input type="checkbox" checked={noeuds} onChange={(e) => setNoeuds(e.target.checked)} /> Aussi sur les nœuds de {nomDe(version)}
              </label>
              <div className="acts start">
                <button
                  className="btn primary"
                  type="button"
                  disabled={!texte.trim()}
                  onClick={() => void agir(() => api.saveVariante(agent.nom, version, texte, noeuds), `${titre} posé`)}
                >
                  {variante ? "Enregistrer et poser" : `Créer « ${titre} »`}
                </button>
                {variante && (
                  <>
                    <button className="btn" type="button" onClick={() => void agir(() => api.relireVariante(agent.nom, version), `Relu depuis ${nomDe(version)}`)}>
                      Relire depuis {nomDe(version)}
                    </button>
                    <button className="btn ghost" type="button" onClick={() => void agir(() => api.deleteVariante(agent.nom, version), `${nomDe(version)} revient à l'agent commun`)}>
                      Supprimer la variante
                    </button>
                  </>
                )}
              </div>
              {variante && (
                <form
                  className="ask"
                  aria-label={`Demander à Claude de ${nomDe(version)}`}
                  onSubmit={(e) => {
                    e.preventDefault();
                    api.demandeVariante(agent.nom, version, demande.trim()).then(
                      (s) => {
                        setDemande("");
                        onCreated(s);
                      },
                      (err: Error) => toast(err.message),
                    );
                  }}
                >
                  <label htmlFor="ag-ask">
                    <b>Demander à Claude de {nomDe(version)} de modifier cette variante</b>
                    <small className="note"> · il propose, tu valides l'écriture ; puis « Relire depuis {nomDe(version)} »</small>
                  </label>
                  <div className="row">
                    <textarea
                      id="ag-ask"
                      rows={2}
                      value={demande}
                      onChange={(e) => setDemande(e.target.value)}
                      placeholder="Ex. : ajoute que store-02 a un disque en fin de vie et qu'il faut prévenir avant toute écriture dessus."
                    />
                    <button className="btn primary" type="submit" disabled={!demande.trim()}>
                      Demander
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
          {resultats && (
            <ul className="resultats" aria-label="Résultat">
              {resultats.map((r, i) => (
                <li key={`${r.machine_id}${i}`} className={r.ok ? "mnote ok" : "mnote err"}>
                  {nomDe(r.machine_id)} : {r.ok ? "à jour" : r.erreur}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
