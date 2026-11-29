import { useEffect, useState } from "react";
import { api } from "../api";
import { EFFORTS, nomModele } from "../labels";
import type { Session, SessionNode } from "../types";

export function findNode(nodes: SessionNode[], id: string): SessionNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const f = findNode(n.children, id);
    if (f) return f;
  }
  return undefined;
}

const liste = (xs: string[]) => (xs.length ? [...new Set(xs)].join(", ") : "aucun");

/** Réglages d'une session et ce qu'elle a utilisé (sous-agents, skills, outils), relu à chaque changement d'état. */
export function Activite({ s }: { s: Session }) {
  const [node, setNode] = useState<SessionNode | null>(null);
  useEffect(() => {
    let vivant = true;
    api.tree().then(
      (t) => vivant && setNode(findNode(t, s.id) ?? null),
      () => vivant && setNode(null),
    );
    return () => {
      vivant = false;
    };
  }, [s.id, s.status]);
  const r = s.reglages;
  return (
    <div className="kv">
      <span>Modèle</span>
      <span>{nomModele(r?.model)}</span>
      <span>Effort</span>
      <span>{r?.effort ? EFFORTS[r.effort] : "par défaut"}</span>
      <span>Atelier</span>
      <span>{r?.atelier === false ? "non chargé" : "agents, skills et CLAUDE.md de la machine"}</span>
      {r?.consignes && (
        <>
          <span>Consignes</span>
          <span className="consignes">{r.consignes}</span>
        </>
      )}
      {node && (
        <>
          <span>Agents</span>
          <span>{liste(node.agents)}</span>
          <span>Skills</span>
          <span>{liste(node.skills)}</span>
          <span>Outils</span>
          <span>
            {node.outils} appel{node.outils > 1 ? "s" : ""}
            {node.en_attente > 0 && ` · ${node.en_attente} accord${node.en_attente > 1 ? "s" : ""} en attente`}
          </span>
        </>
      )}
    </div>
  );
}
