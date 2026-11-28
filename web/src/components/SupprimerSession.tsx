import { useState } from "react";
import { api } from "../api";
import type { Session } from "../types";
import { useToast } from "./bits";

const OCCUPEE = new Set<Session["status"]>(["running", "waiting_approval"]);

/** Les sessions qui partent de celle-ci (sous-sessions, forks), à toute profondeur. */
export function descendantes(id: string, sessions: Session[]): Session[] {
  const out: Session[] = [];
  const file = [id];
  while (file.length) {
    const p = file.shift();
    for (const s of sessions) {
      if (s.parent_id !== p) continue;
      out.push(s);
      file.push(s.id);
    }
  }
  return out;
}

/** Supprime une session (et ce qui en part) après confirmation. Refusé pendant un tour. */
export function SupprimerSession({ s, sessions, onDeleted }: { s: Session; sessions: Session[]; onDeleted: (ids: string[]) => void }) {
  const toast = useToast();
  const [confirmer, setConfirmer] = useState(false);
  const enfants = descendantes(s.id, sessions);
  const occupee = [s, ...enfants].some((x) => OCCUPEE.has(x.status));

  if (!confirmer)
    return (
      <button
        className="btn small danger"
        type="button"
        disabled={occupee}
        title={occupee ? "Attends la fin du tour en cours" : "Supprimer la session et son historique"}
        onClick={() => setConfirmer(true)}
      >
        Supprimer
      </button>
    );
  return (
    <span className="row" role="group" aria-label="Confirmer la suppression">
      <span className="note">
        Supprimer « {s.title} »{enfants.length > 0 && ` et ${enfants.length} session${enfants.length > 1 ? "s" : ""} qui en part${enfants.length > 1 ? "ent" : ""}`} ?
      </span>
      <button
        className="btn small danger"
        type="button"
        onClick={() =>
          void api.deleteSession(s.id).then(
            (r) => onDeleted(r.supprimees),
            (e: Error) => toast(e.message),
          )
        }
      >
        Oui, supprimer
      </button>
      <button className="btn small" type="button" onClick={() => setConfirmer(false)}>
        Annuler
      </button>
    </span>
  );
}

/** Supprimer d'un coup les sessions cochées ; une session cochée part avec ce qui en descend. */
export function Nettoyer({ sessions, onDeleted }: { sessions: Session[]; onDeleted: (ids: string[]) => void }) {
  const toast = useToast();
  const [choix, setChoix] = useState<Set<string>>(new Set());
  const [occupe, setOccupe] = useState(false);
  const libres = [...sessions].filter((s) => !OCCUPEE.has(s.status)).sort((a, b) => (a.updated_at ?? a.created_at).localeCompare(b.updated_at ?? b.created_at));

  async function supprimer() {
    setOccupe(true);
    const parties = new Set<string>();
    for (const id of choix) {
      if (parties.has(id)) continue; // déjà partie avec une session parente
      try {
        const r = await api.deleteSession(id);
        r.supprimees.forEach((x) => parties.add(x));
      } catch (e) {
        toast((e as Error).message);
      }
    }
    setChoix(new Set());
    setOccupe(false);
    if (parties.size) {
      onDeleted([...parties]);
      toast(`${parties.size} session${parties.size > 1 ? "s" : ""} supprimée${parties.size > 1 ? "s" : ""}`);
    }
  }

  if (libres.length === 0) return null;
  return (
    <details className="bloc nettoyer">
      <summary>Nettoyer les sessions</summary>
      <p className="note">Coche celles que tu n'utilises plus, les plus anciennes d'abord. Leur historique est supprimé, ainsi que les sessions qui en partent.</p>
      <ul className="ckl colonne" aria-label="Sessions à supprimer">
        {libres.map((s) => (
          <li key={s.id}>
            <label>
              <input
                type="checkbox"
                checked={choix.has(s.id)}
                onChange={(e) =>
                  setChoix((c) => {
                    const n = new Set(c);
                    if (e.target.checked) n.add(s.id);
                    else n.delete(s.id);
                    return n;
                  })
                }
              />
              {s.title}
              <span className="note mono">{(s.updated_at ?? s.created_at).slice(0, 16).replace("T", " ")}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="row">
        <button className="btn small danger" type="button" disabled={occupe || choix.size === 0} onClick={() => void supprimer()}>
          Supprimer la sélection ({choix.size})
        </button>
      </div>
    </details>
  );
}
