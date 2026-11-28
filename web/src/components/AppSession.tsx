import { useEffect, useState } from "react";
import { api } from "../api";
import { ACTIVE, type Session } from "../types";

/** La session ouverte d'un type donné (principale, Claude Remote), s'il y en a une. */
export function ouverte(sessions: Session[], kind: Session["kind"]): Session | undefined {
  return sessions.find((s) => s.kind === kind && (ACTIVE.has(s.status) || s.status === "paused"));
}

/** « Claude Remote » : la session qui ne s'occupe que de l'app. Ouvre celle déjà en cours, sinon propose de la lancer. */
export function AppSession({ sessions, onCreated }: { sessions: Session[]; onCreated: (s: Session) => void }) {
  const [occupe, setOccupe] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const deja = ouverte(sessions, "app");

  useEffect(() => {
    if (deja) location.replace(`#/session/${deja.id}`);
  }, [deja]);

  const lancer = () => {
    setOccupe(true);
    setErreur(null);
    api.app().then(onCreated, (e: Error) => {
      setErreur(e.message);
      setOccupe(false);
    });
  };

  return (
    <div className="pad">
      <div className="head">
        <div>
          <h1>Claude Remote</h1>
          <p>La session qui gère l'app elle-même : pose-lui tes questions sur claude-remote.</p>
        </div>
      </div>
      <div className="later">
        <p>
          Elle tourne sur le nœud de contact, dans le dépôt de claude-remote, avec son CLAUDE.md et ses outils (graphify,
          ponytail). Elle ne s'occupe que de l'app : ses réglages, ses machines et ses clés, ses mises à jour. Pour agir
          sur une machine d'un cluster, ouvre une session sur cette machine.
        </p>
        <button className="btn primary" type="button" disabled={occupe} onClick={lancer}>
          {occupe ? "Ouverture…" : "Ouvrir la session Claude Remote"}
        </button>
        {erreur && (
          <p className="formerr" role="alert">
            {erreur}
          </p>
        )}
      </div>
    </div>
  );
}
