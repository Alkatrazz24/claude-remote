import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import type { Domaine, MembreEquipe, Session, SessionEvent } from "../types";
import { Pill, useToast } from "./bits";

/* L'équipe Claude d'un serveur (une session dédiée par domaine), la clôture d'une session et sa review ponytail. */

export const DOMAINES: Record<Domaine, string> = {
  reseau: "le réseau : interfaces, DNS, pare-feu, ports",
  logiciels: "les paquets, versions et mises à jour",
  monitoring: "la santé : charge, services en échec, journaux",
  stockage: "disques, RAID, partages et sauvegardes",
  graphe: "le graphe graphify : dépendances, chemins, ce qui manque de doc",
};

/** Un tiroir au-dessus de tout : rendu dans <body>, hors de l'écran animé qui le décalerait. */
function Tiroir({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  return createPortal(
    <div className="overlay" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-label={label} onClick={(e) => e.stopPropagation()}>
        {children}
      </aside>
    </div>,
    document.body,
  );
}

export function useEquipe(): [MembreEquipe[], () => void] {
  const [membres, setMembres] = useState<MembreEquipe[]>([]);
  const relire = useCallback(() => {
    api
      .equipe()
      .then(setMembres)
      .catch(() => undefined);
  }, []);
  useEffect(relire, [relire]);
  return [membres, relire];
}

function Reglages({ m, onClose, onSaved }: { m: MembreEquipe; onClose: () => void; onSaved: () => void }) {
  const [skills, setSkills] = useState(m.skills.join(", "));
  const [contexte, setContexte] = useState(m.contexte);
  const [memoire, setMemoire] = useState(m.memoire);
  const toast = useToast();
  const enregistrer = async () => {
    try {
      const liste = skills.split(/[\s,]+/).filter(Boolean);
      await api.saveMembre(m.serveur_id, m.domaine, { skills: liste, contexte, memoire });
      toast(`Claude ${m.titre} : réglages enregistrés`);
      onSaved();
      onClose();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <Tiroir label={`Réglages du Claude ${m.titre}`} onClose={onClose}>
        <h2>Claude {m.titre}</h2>
        <p className="note">Tout ceci entre dans les consignes de chaque nouvelle session dédiée, avec le dernier relevé des machines.</p>
        <label className="note" htmlFor="eq-skills">
          Skills (installées sur le serveur)
        </label>
        <input id="eq-skills" value={skills} onChange={(e) => setSkills(e.target.value)} />
        <label className="note" htmlFor="eq-ctx">
          Contexte : ce qu'il doit savoir (plan d'adressage, conventions, documentation…)
        </label>
        <textarea id="eq-ctx" rows={6} value={contexte} onChange={(e) => setContexte(e.target.value)} />
        <label className="note" htmlFor="eq-mem">
          Mémoire : les comptes rendus des sessions closes
        </label>
        <textarea id="eq-mem" rows={8} className="mono" value={memoire} onChange={(e) => setMemoire(e.target.value)} />
        <div className="row">
          <button type="button" className="btn primary" onClick={() => void enregistrer()}>
            Enregistrer
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Annuler
          </button>
        </div>
    </Tiroir>
  );
}

/** Les sessions dédiées d'un serveur : leur état, les ouvrir, régler leurs skills, contexte et mémoire. */
export function EquipeClaude({
  serveurId,
  membres,
  sessions,
  onCreated,
  onChanged,
}: {
  serveurId: string;
  membres: MembreEquipe[];
  sessions: Session[];
  onCreated: (s: Session) => void;
  onChanged: () => void;
}) {
  const [regle, setRegle] = useState<MembreEquipe | null>(null);
  const toast = useToast();
  const ouvrir = async (m: MembreEquipe) => {
    try {
      const s = await api.ouvrirMembre(m.serveur_id, m.domaine);
      onChanged();
      if (s.id === m.session_id) location.hash = `#/session/${s.id}`;
      else onCreated(s);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const liste = membres.filter((m) => m.serveur_id === serveurId);
  if (liste.length === 0) return null;
  return (
    <section className="bloc">
      <h2>Équipe Claude</h2>
      <p className="note">Une session dédiée par domaine, qui garde ses skills, son contexte et sa mémoire d'une fois sur l'autre.</p>
      <div className="equipe">
        {liste.map((m) => {
          const s = sessions.find((x) => x.id === m.session_id);
          const ouverte = s && s.status !== "done";
          return (
            <div key={m.domaine} className="membre">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <b>Claude {m.titre}</b>
                {ouverte ? <Pill status={s.status} /> : <span className="pill s-pause">au repos</span>}
              </div>
              <p className="note">{DOMAINES[m.domaine]}</p>
              <p className="note mono">
                {m.skills.length} skills · {m.contexte ? "contexte" : "sans contexte"} · mémoire {m.memoire ? `${m.memoire.split("\n## ").length} cr` : "vide"}
              </p>
              <div className="row">
                <button type="button" className="btn small primary" onClick={() => void ouvrir(m)}>
                  {ouverte ? "Reprendre" : "Ouvrir"}
                </button>
                <button type="button" className="btn small" onClick={() => setRegle(m)}>
                  Réglages
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {regle && <Reglages m={regle} onClose={() => setRegle(null)} onSaved={onChanged} />}
    </section>
  );
}

/** En haut d'un onglet du cluster : poser une question au Claude du domaine, sans quitter l'écran. */
export function DemanderAuMembre({
  serveurId,
  domaine,
  titre,
  onCreated,
}: {
  serveurId: string;
  domaine: Domaine;
  titre: string;
  onCreated: (s: Session) => void;
}) {
  const [texte, setTexte] = useState("");
  const [envoi, setEnvoi] = useState(false);
  const toast = useToast();
  const envoyer = async () => {
    if (!texte.trim()) return;
    setEnvoi(true);
    try {
      onCreated(await api.ouvrirMembre(serveurId, domaine, texte.trim()));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setEnvoi(false);
    }
  };
  return (
    <form
      className="demander"
      onSubmit={(e) => {
        e.preventDefault();
        void envoyer();
      }}
    >
      <span className="who">Claude {titre}</span>
      <input value={texte} onChange={(e) => setTexte(e.target.value)} placeholder={`Demander au Claude ${titre}…`} aria-label={`Demander au Claude ${titre}`} />
      <button className="btn small primary" disabled={envoi || !texte.trim()}>
        Demander
      </button>
    </form>
  );
}

/** Clore une session : compte rendu, sous-sessions encore ouvertes closes ou rattachées, mémoire de l'équipe. */
export function Cloturer({ s, sessions, onClose }: { s: Session; sessions: Session[]; onClose: () => void }) {
  const enfants = sessions.filter((x) => x.parent_id === s.id && x.status !== "done");
  const [cr, setCr] = useState("");
  const [devenir, setDevenir] = useState<"clore" | "rattacher">("clore");
  const [memoire, setMemoire] = useState<Domaine | "">("");
  const [erreur, setErreur] = useState<string | null>(null);
  const toast = useToast();
  const clore = async () => {
    try {
      await api.clore(s.id, { compte_rendu: cr, enfants: devenir, memoire: memoire || null });
      toast(`« ${s.title} » close`);
      onClose();
    } catch (e) {
      setErreur((e as Error).message);
    }
  };
  return (
    <Tiroir label="Clore la session" onClose={onClose}>
        <h2>Clore « {s.title} »</h2>
        <label className="note" htmlFor="cl-cr">
          Compte rendu : ce qui a été fait, ce qui reste
        </label>
        <textarea id="cl-cr" rows={6} value={cr} onChange={(e) => setCr(e.target.value)} />
        {enfants.length > 0 && (
          <fieldset className="choix">
            <legend className="note">{enfants.length} sous-session(s) encore ouverte(s)</legend>
            <label>
              <input type="radio" checked={devenir === "clore"} onChange={() => setDevenir("clore")} /> Les clore aussi
            </label>
            <label>
              <input type="radio" checked={devenir === "rattacher"} onChange={() => setDevenir("rattacher")} /> Les rattacher à la
              session parente
            </label>
          </fieldset>
        )}
        <label className="note" htmlFor="cl-mem">
          Garder le compte rendu dans la mémoire d'un Claude dédié du cluster
        </label>
        <select id="cl-mem" value={memoire} onChange={(e) => setMemoire(e.target.value as Domaine | "")}>
          <option value="">Non</option>
          {(Object.keys(DOMAINES) as Domaine[]).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <p className="note">Les propositions de sous-session en attente seront refusées.</p>
        {erreur && <p className="formerr">{erreur}</p>}
        <div className="row">
          <button type="button" className="btn primary" onClick={() => void clore()}>
            Clore
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Annuler
          </button>
        </div>
    </Tiroir>
  );
}

export interface Remarque {
  gravite: "important" | "détail";
  texte: string;
}

/** Les remarques d'une review ponytail : une ligne « - [important] … » ou « - [détail] … » chacune. */
export function remarques(events: SessionEvent[]): Remarque[] {
  const dernier = [...events].reverse().find((e) => e.type === "assistant_message");
  const texte = typeof dernier?.payload.text === "string" ? dernier.payload.text : "";
  return [...texte.matchAll(/^\s*-\s*\[(important|détail|detail)\]\s*(.+)$/gim)].map((m) => ({
    gravite: m[1]!.toLowerCase() === "important" ? "important" : "détail",
    texte: m[2]!.trim(),
  }));
}

/** Dans une review ponytail : chaque remarque à faire corriger par la session relue, ou à ignorer. */
export function RemarquesReview({ s, events, relue }: { s: Session; events: SessionEvent[]; relue: Session | undefined }) {
  const [faites, setFaites] = useState<Record<number, "corrigée" | "ignorée">>({});
  const toast = useToast();
  const liste = remarques(events);
  if (!relue || liste.length === 0) return null;
  const corriger = async (i: number, r: Remarque) => {
    try {
      await api.send(relue.id, `Corrige ce point relevé par la review ponytail (« ${s.title} ») :\n${r.texte}`);
      setFaites((f) => ({ ...f, [i]: "corrigée" }));
      toast(`Demandé à « ${relue.title} »`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="bloc review">
      <h2>Remarques de la review</h2>
      <ul className="checks">
        {liste.map((r, i) => (
          <li key={i} className={faites[i] ? "muted" : undefined}>
            <span className={`pill ${r.gravite === "important" ? "s-err" : "s-pause"}`}>{r.gravite}</span>
            <span className="t">{r.texte}</span>
            {faites[i] ? (
              <small className="note">{faites[i]}</small>
            ) : (
              <span className="row acts">
                <button type="button" className="btn small primary" onClick={() => void corriger(i, r)}>
                  Corriger
                </button>
                <button type="button" className="btn small" onClick={() => setFaites((f) => ({ ...f, [i]: "ignorée" }))}>
                  Ignorer
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
