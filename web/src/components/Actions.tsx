import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import type { EntreeJournal } from "../types";
import { useToast } from "./bits";

/** Un bouton qui demande un second clic pour les actions qui coupent un service ou une machine. */
export function Confirmer({
  children,
  confirmer = "Confirmer ?",
  onConfirm,
  className = "btn small",
}: {
  children: ReactNode;
  confirmer?: string;
  onConfirm: () => void;
  className?: string;
}) {
  const [arme, setArme] = useState(false);
  useEffect(() => {
    if (!arme) return;
    const t = setTimeout(() => setArme(false), 4000);
    return () => clearTimeout(t);
  }, [arme]);
  return (
    <button
      type="button"
      className={`${className}${arme ? " danger" : ""}`}
      onClick={() => {
        if (arme) {
          setArme(false);
          onConfirm();
        } else setArme(true);
      }}
    >
      {arme ? confirmer : children}
    </button>
  );
}

/** Lance une action suivie dans le journal ; le résultat arrive dans les actions en bas de l'écran. */
export function useAction() {
  const toast = useToast();
  return async (lancer: () => Promise<EntreeJournal>) => {
    try {
      const e = await lancer();
      toast(`${e.action} : lancé, suivi dans les actions en bas`);
    } catch (err) {
      toast((err as Error).message);
    }
  };
}

/** Démarrer, arrêter, redémarrer un service ou un conteneur. */
export function BoutonsService({ machineId, nom, actif, conteneur = false }: { machineId: string; nom: string; actif: string; conteneur?: boolean }) {
  const agir = useAction();
  const lancer = (action: "restart" | "start" | "stop") => () =>
    void agir(() => (conteneur ? api.conteneur(machineId, nom, action) : api.service(machineId, nom, action)));
  const tourne = conteneur ? /^up|running/i.test(actif) : actif === "active";
  return (
    <span className="row acts">
      {tourne ? (
        <>
          <Confirmer onConfirm={lancer("restart")}>Redémarrer</Confirmer>
          <Confirmer onConfirm={lancer("stop")}>Arrêter</Confirmer>
        </>
      ) : (
        <button type="button" className="btn small" onClick={lancer("start")}>
          Démarrer
        </button>
      )}
      {!conteneur && (
        <a className="btn small" href={`#/machine/${machineId}/journaux/${encodeURIComponent(nom)}`}>
          Journaux
        </a>
      )}
    </span>
  );
}
