import { useEffect, useState } from "react";
import { api } from "../api";
import { machineType } from "../labels";
import { ACTIVE, type Alerte, type Atelier, type AtelierGenre, type EtatMachine, type Machine, type Services, type Session } from "../types";
import { BoutonsService } from "./Actions";
import { LogicielsTab, ReseauTab, TableauTab } from "./ClusterTabs";
import { DemanderAuMembre, EquipeClaude, useEquipe } from "./Equipe";
import { FicheDoc } from "./FicheDoc";
import { TachesTab } from "./TachesTab";
import { ArbreSessions } from "./TreeView";
import { envDeSession } from "../tree";
import { useToast } from "./bits";

export type EnvTab = "tableau" | "taches" | "sessions" | "reseau" | "logiciels" | "services" | "graphe" | "machines" | "atelier";
export const ENV_TABS: [EnvTab, string][] = [
  ["tableau", "Tableau de bord"],
  ["taches", "Tâches"],
  ["sessions", "Arbre des sessions"],
  ["reseau", "Réseau"],
  ["logiciels", "Logiciels"],
  ["services", "Services et vérifications"],
  ["graphe", "Graphe et documentation"],
  ["machines", "Machines"],
  ["atelier", "Agents, skills et documentation"],
];

interface Props {
  serveur: Machine;
  machines: Machine[];
  sessions: Session[];
  tab: EnvTab;
  onCreated: (s: Session) => void;
  onDeleted?: (ids: string[]) => void;
  etats?: Record<string, EtatMachine>;
  alertes?: Alerte[];
  reducedMotion?: boolean;
}

/** L'environnement d'un serveur : lui et ses nœuds, ce qui y tourne, et ce que Claude y trouve. */
export function EnvView({ serveur, machines, sessions, tab, onCreated, onDeleted, etats = {}, alertes = [], reducedMotion }: Props) {
  const membres = [serveur, ...machines.filter((m) => m.parent_id === serveur.id)];
  const base = `#/env/${serveur.id}`;
  const [equipe, relireEquipe] = useEquipe();
  const demander = (domaine: "reseau" | "logiciels" | "monitoring" | "graphe", titre: string) => (
    <DemanderAuMembre serveurId={serveur.id} domaine={domaine} titre={titre} onCreated={onCreated} />
  );
  return (
    <div className="pad">
      <div className="head">
        <div>
          <h1>Environnement {serveur.name}</h1>
          <p className="note">
            {serveur.ssh_target} · {membres.length - 1} nœud{membres.length > 2 ? "s" : ""}. Tout ce qui est ici ne vaut que pour{" "}
            {serveur.name}.
          </p>
        </div>
        <div className="row">
          <a className="btn" href={`#/terminal/${serveur.id}`}>
            Terminal
          </a>
          <a className="btn" href="#/nouvelle">
            Nouvelle session
          </a>
        </div>
      </div>
      <nav className="tabs" aria-label="Environnement">
        {ENV_TABS.map(([t, label]) => (
          <a key={t} href={`${base}/${t}`} aria-current={tab === t ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {tab === "tableau" && (
        <>
          <EquipeClaude serveurId={serveur.id} membres={equipe} sessions={sessions} onCreated={onCreated} onChanged={relireEquipe} />
          <TableauTab membres={membres} etats={etats} alertes={alertes} />
        </>
      )}
      {tab === "taches" && <TachesTab serveur={serveur} membres={membres} sessions={sessions} />}
      {tab === "sessions" && (
        <ArbreSessions
          sessions={sessions.filter((s) => envDeSession(s, machines) === serveur.id)}
          machines={machines}
          onCreated={onCreated}
          onDeleted={onDeleted}
          reducedMotion={reducedMotion}
        />
      )}
      {tab === "reseau" && demander("reseau", "Réseau")}
      {tab === "reseau" && <ReseauTab membres={membres} etats={etats} alertes={alertes} />}
      {tab === "logiciels" && demander("logiciels", "Logiciels")}
      {tab === "logiciels" && <LogicielsTab membres={membres} etats={etats} alertes={alertes} />}
      {tab === "services" && demander("monitoring", "Monitoring")}
      {tab === "services" && <ServicesTab membres={membres} />}
      {tab === "graphe" && demander("graphe", "Graphe")}
      {tab === "graphe" && (
        <FicheDoc machine={serveur} machines={machines} etats={etats} onCreated={onCreated} />
      )}
      {tab === "machines" && <MachinesTab membres={membres} sessions={sessions} />}
      {tab === "atelier" && <AtelierTab membres={membres} onCreated={onCreated} />}
    </div>
  );
}

type Lu = { ok: true; s: Services } | { ok: false; erreur: string };

/** Lit les services de chaque machine en parallèle ; une machine injoignable n'empêche pas les autres. */
// shortcut: une requête SSH par machine, toutes en même temps ; à limiter si un cluster dépasse quelques dizaines de nœuds.
function ServicesTab({ membres }: { membres: Machine[] }) {
  const [lus, setLus] = useState<Record<string, Lu>>({});
  const [tour, setTour] = useState(0);
  const ids = membres.map((m) => m.id).join(",");
  useEffect(() => {
    let vivant = true;
    setLus({});
    for (const id of ids.split(",")) {
      api.services(id).then(
        (s) => vivant && setLus((x) => ({ ...x, [id]: { ok: true, s } })),
        (e: Error) => vivant && setLus((x) => ({ ...x, [id]: { ok: false, erreur: e.message } })),
      );
    }
    return () => {
      vivant = false;
    };
  }, [ids, tour]);

  const echecs = membres.flatMap((m) => {
    const l = lus[m.id];
    if (!l) return [];
    if (!l.ok) return [{ machine: m.name, texte: `injoignable : ${l.erreur}` }];
    return l.s.en_echec.map((n) => ({ machine: m.name, texte: `${n} en échec` }));
  });
  const enCours = membres.filter((m) => !lus[m.id]).length;

  // « Où tourne quoi » : chaque service suivi (Grafana, Prometheus…) et les machines où il est.
  const suivis = new Map<string, { machine: string; actif: string }[]>();
  for (const m of membres) {
    const l = lus[m.id];
    if (!l?.ok) continue;
    for (const s of l.s.services) {
      if (!s.connu) continue;
      suivis.set(s.connu, [...(suivis.get(s.connu) ?? []), { machine: m.name, actif: s.actif }]);
    }
  }

  return (
    <>
      <section className="bloc">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>Vérifications</h2>
          <button className="btn" onClick={() => setTour((t) => t + 1)} disabled={enCours > 0}>
            Relancer
          </button>
        </div>
        {enCours > 0 && <p className="note">Lecture de {enCours} machine(s)…</p>}
        {enCours === 0 && echecs.length === 0 && <p className="ok-line">Tout est OK sur {membres.length} machine(s).</p>}
        {echecs.length > 0 && (
          <ul className="checks">
            {echecs.map((e, i) => (
              <li key={i}>
                <span className="sdot" style={{ background: "var(--crit)" }} />
                <b className="mono">{e.machine}</b> {e.texte}
              </li>
            ))}
          </ul>
        )}
      </section>
      {suivis.size > 0 && (
        <section className="bloc">
          <h2>Où tourne quoi</h2>
          <ul className="checks">
            {[...suivis].map(([nom, ou]) => (
              <li key={nom}>
                <b>{nom}</b>
                {ou.map((o) => (
                  <span key={o.machine} className={`pill ${o.actif === "active" ? "s-done" : o.actif === "failed" ? "s-err" : "s-idle"}`}>
                    {o.machine} · {o.actif}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
      {membres.map((m) => {
        const l = lus[m.id];
        if (!l?.ok) return null;
        return (
          <details key={m.id} className="bloc">
            <summary>
              <b className="mono">{m.name}</b> · {l.s.services.length} services, {l.s.conteneurs.length} conteneurs, {l.s.ports.length} ports
              {!l.s.systemd && " · sans systemd"}
            </summary>
            <div className="tbl">
              <table>
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>État</th>
                    <th>Description</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {l.s.services.map((s) => (
                    <tr key={s.nom}>
                      <td className="mono">{s.connu ? <b>{s.nom}</b> : s.nom}</td>
                      <td>
                        {s.actif}
                        {s.detail ? ` (${s.detail})` : ""}
                      </td>
                      <td>{s.description}</td>
                      <td>
                        <BoutonsService machineId={m.id} nom={s.nom} actif={s.actif} />
                      </td>
                    </tr>
                  ))}
                  {l.s.conteneurs.map((c) => (
                    <tr key={`${c.moteur}:${c.nom}`}>
                      <td className="mono">{c.nom}</td>
                      <td>{c.statut}</td>
                      <td>
                        {c.moteur} · <span className="mono">{c.image}</span>
                      </td>
                      <td>
                        <BoutonsService machineId={m.id} nom={c.nom} actif={c.statut} conteneur />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {l.s.ports.length > 0 && <p className="note mono">Ports : {l.s.ports.join(", ")}</p>}
          </details>
        );
      })}
    </>
  );
}

function MachinesTab({ membres, sessions }: { membres: Machine[]; sessions: Session[] }) {
  return (
    <div className="tbl">
      <table>
        <thead>
          <tr>
            <th>Machine</th>
            <th>Type</th>
            <th>Accès</th>
            <th>Sessions actives</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {membres.map((m) => (
            <tr key={m.id}>
              <td className="mono">
                <a href={`#/machine/${m.id}`}>{m.name}</a>
              </td>
              <td>{machineType(m)}</td>
              <td className="mono">{m.ssh_target ?? "local"}</td>
              <td>{sessions.filter((s) => s.machine_id === m.id && ACTIVE.has(s.status)).length}</td>
              <td>
                <a className="btn" href={`#/terminal/${m.id}`}>
                  Terminal
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const GENRES: [AtelierGenre, string][] = [
  ["agents", "Agents"],
  ["skills", "Skills"],
];
const NOM = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Agents, skills et CLAUDE.md d'une machine de l'environnement, à modifier soi-même ou à demander à Claude. */
function AtelierTab({ membres, onCreated }: { membres: Machine[]; onCreated: (s: Session) => void }) {
  const toast = useToast();
  const [cible, setCible] = useState(membres[0]?.id ?? "");
  const [at, setAt] = useState<Atelier | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [nouveau, setNouveau] = useState<{ genre: AtelierGenre; nom: string }>({ genre: "agents", nom: "" });
  const [consigne, setConsigne] = useState("");

  useEffect(() => {
    let vivant = true;
    setAt(null);
    setErreur(null);
    api.atelier(cible).then(
      (a) => vivant && setAt(a),
      (e: Error) => vivant && setErreur(e.message),
    );
    return () => {
      vivant = false;
    };
  }, [cible]);

  async function agir(action: () => Promise<unknown>, ok: string) {
    try {
      await action();
      toast(ok);
      setAt(await api.atelier(cible));
    } catch (e) {
      toast((e as Error).message);
    }
  }

  async function demander() {
    try {
      onCreated(await api.askAtelier(cible, nouveau.genre, NOM.test(nouveau.nom) ? nouveau.nom : null, consigne.trim()));
    } catch (e) {
      toast((e as Error).message);
    }
  }

  return (
    <>
      <div className="field">
        <label htmlFor="at-cible">Machine</label>
        <select id="at-cible" value={cible} onChange={(e) => setCible(e.target.value)}>
          {membres.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({machineType(m)})
            </option>
          ))}
        </select>
        <a className="btn" href="#/catalogue">
          Ajouter depuis le catalogue
        </a>
        <a className="btn" href="#/catalogue/agents">
          Variantes d'agents
        </a>
      </div>
      {erreur && <p className="errbox">{erreur}</p>}
      {!at && !erreur && <p className="note">Lecture du dossier ~/.claude…</p>}
      {at && (
        <>
          {GENRES.map(([genre, titre]) => (
            <section key={genre} className="bloc">
              <h2>
                {titre} <small className="note">{at[genre].length}</small>
              </h2>
              {at[genre].length === 0 && <p className="note">Aucun pour l'instant.</p>}
              {at[genre].map((it) => (
                <Fichier
                  key={it.nom}
                  titre={it.nom}
                  contenu={it.contenu}
                  onSave={(c) => agir(() => api.saveAtelier(cible, genre, it.nom, c), `${it.nom} enregistré`)}
                  onDelete={() => agir(() => api.deleteAtelier(cible, genre, it.nom), `${it.nom} supprimé`)}
                />
              ))}
            </section>
          ))}
          <section className="bloc">
            <h2>Documentation (CLAUDE.md)</h2>
            <Fichier
              titre="CLAUDE.md"
              contenu={at.documentation}
              onSave={(c) => agir(() => api.saveDocumentation(cible, c), "Documentation enregistrée")}
            />
          </section>
          <section className="bloc">
            <h2>Ajouter ou faire modifier par Claude</h2>
            <div className="row">
              <select aria-label="Genre" value={nouveau.genre} onChange={(e) => setNouveau({ ...nouveau, genre: e.target.value as AtelierGenre })}>
                <option value="agents">agent</option>
                <option value="skills">skill</option>
              </select>
              <input
                aria-label="Nom"
                placeholder="nom (ex. stockage)"
                value={nouveau.nom}
                onChange={(e) => setNouveau({ ...nouveau, nom: e.target.value })}
              />
              <button
                className="btn"
                disabled={!NOM.test(nouveau.nom)}
                onClick={() =>
                  agir(
                    () => api.saveAtelier(cible, nouveau.genre, nouveau.nom, modele(nouveau.genre, nouveau.nom)),
                    `${nouveau.nom} créé`,
                  )
                }
              >
                Créer
              </button>
            </div>
            <textarea
              aria-label="Consigne pour Claude"
              rows={3}
              placeholder="Ex. : enrichis l'agent stockage avec la carte des disques de ce serveur."
              value={consigne}
              onChange={(e) => setConsigne(e.target.value)}
            />
            <div className="row">
              <button className="btn primary" disabled={!consigne.trim()} onClick={demander}>
                Demander à Claude
              </button>
              <span className="note">Claude ouvre une session sur la machine ; chaque modification passe par ton accord.</span>
            </div>
          </section>
        </>
      )}
    </>
  );
}

function modele(genre: AtelierGenre, nom: string): string {
  return genre === "agents"
    ? `---\nname: ${nom}\ndescription: À compléter\n---\n\nRôle de l'agent ${nom}.\n`
    : `---\nname: ${nom}\ndescription: À compléter\n---\n\n# ${nom}\n`;
}

/** Un fichier repliable, modifiable sur place. La suppression demande un second clic. */
function Fichier({ titre, contenu, onSave, onDelete }: { titre: string; contenu: string; onSave: (c: string) => void; onDelete?: () => void }) {
  const [texte, setTexte] = useState(contenu);
  const [confirmer, setConfirmer] = useState(false);
  useEffect(() => setTexte(contenu), [contenu]);
  return (
    <details className="fichier">
      <summary className="mono">
        {titre}
        {texte !== contenu && " · modifié"}
      </summary>
      <textarea aria-label={`Contenu de ${titre}`} rows={10} value={texte} onChange={(e) => setTexte(e.target.value)} />
      <div className="row">
        <button className="btn primary" disabled={texte === contenu} onClick={() => onSave(texte)}>
          Enregistrer
        </button>
        {onDelete &&
          (confirmer ? (
            <button className="btn danger" onClick={onDelete}>
              Confirmer la suppression
            </button>
          ) : (
            <button className="btn" onClick={() => setConfirmer(true)}>
              Supprimer
            </button>
          ))}
      </div>
    </details>
  );
}
