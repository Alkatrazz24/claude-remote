import { useEffect, useState } from "react";
import { api } from "../api";
import { tokens } from "../contexte";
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

/** Tokens d'une session et de toutes ses sous-sessions, forks compris. */
export function tokensArbre(n: SessionNode): { total: number; sous: number } {
  let total = n.tokens ?? 0;
  let sous = 0;
  for (const c of n.children) {
    const t = tokensArbre(c);
    total += t.total;
    sous += 1 + t.sous;
  }
  return { total, sous };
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
  const arbre = node ? tokensArbre(node) : null;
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
          <span>Tokens</span>
          <span title="Entrée, cache et sortie, depuis le début">
            {tokens(node.tokens ?? 0)}
            {arbre && arbre.sous > 0 && ` · ${tokens(arbre.total)} avec ${arbre.sous} sous-session${arbre.sous > 1 ? "s" : ""}`}
          </span>
        </>
      )}
    </div>
  );
}
