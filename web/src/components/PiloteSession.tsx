// Comme dans Claude Desktop : choisir le modèle et l'effort à tout moment de la discussion, et voir où en est
// la fenêtre de contexte. Un changement vaut à partir du message suivant (le tour en cours garde le sien).
import { useState } from "react";
import { api } from "../api";
import { type ResumeContexte, pourcent, tokens } from "../contexte";
import { EFFORTS, type Effort, MODELES, hhmm, nomModele } from "../labels";
import type { Session } from "../types";

export function ChoixModele({ s, ctx }: { s: Session; ctx: ResumeContexte }) {
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const r = s.reglages;
  const modele = r?.model ?? "";
  const effort = r?.effort ?? "";
  const ferme = s.status === "done";
  // Sans choix, le modèle par défaut de Claude Code : on affiche celui qui a servi le dernier tour.
  const defaut = ctx.dernier?.modele ? `Par défaut (${nomModele(ctx.dernier.modele)})` : "Par défaut";
  const connu = !modele || MODELES.some((m) => m.id === modele);

  async function regler(champ: { model?: string | null; effort?: Effort | null }) {
    setEnvoi(true);
    setErreur(null);
    try {
      await api.regler(s.id, champ);
    } catch (e) {
      setErreur((e as Error).message);
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <span className="pilote">
      <label className="sr" htmlFor={`modele-${s.id}`}>
        Modèle de la session
      </label>
      <select
        id={`modele-${s.id}`}
        className="chip"
        value={modele}
        disabled={ferme || envoi}
        title={s.status === "running" ? "Vaut à partir du prochain message" : "Modèle des prochains messages"}
        onChange={(e) => void regler({ model: e.target.value || null })}
      >
        <option value="">{defaut}</option>
        {!connu && <option value={modele}>{nomModele(modele)}</option>}
        {MODELES.map((m) => (
          <option key={m.id} value={m.id} title={m.aide}>
            {m.nom}
          </option>
        ))}
      </select>
      <label className="sr" htmlFor={`effort-${s.id}`}>
        Effort de la session
      </label>
      <select
        id={`effort-${s.id}`}
        className="chip"
        value={effort}
        disabled={ferme || envoi}
        title="Combien Claude réfléchit avant de répondre"
        onChange={(e) => void regler({ effort: (e.target.value || null) as Effort | null })}
      >
        <option value="">Effort par défaut</option>
        {(Object.keys(EFFORTS) as Effort[]).map((k) => (
          <option key={k} value={k}>
            Effort {EFFORTS[k]}
          </option>
        ))}
      </select>
      {erreur && (
        <span className="formerr" role="alert">
          {erreur}
        </span>
      )}
    </span>
  );
}

/** Petite jauge à côté du bouton Envoyer : part de la fenêtre de contexte occupée. */
export function JaugeContexte({ ctx }: { ctx: ResumeContexte }) {
  const p = pourcent(ctx.dernier);
  const d = ctx.dernier;
  const titre = d
    ? `Contexte : ${tokens(d.occupe)}${d.fenetre ? ` sur ${tokens(d.fenetre)}` : ""} tokens`
    : "Contexte : connu après le premier tour";
  return (
    <span className={`jauge${p !== null && p >= 80 ? " haute" : ""}`} title={titre} aria-label={titre}>
      <span className="barre" aria-hidden>
        <i style={{ width: `${p ?? 0}%` }} />
      </span>
      {p !== null ? `${p} %` : "—"}
    </span>
  );
}

/** Le détail, dans le panneau de la session : fenêtre, tokens depuis le début, compactions. */
export function DetailContexte({ ctx }: { ctx: ResumeContexte }) {
  const d = ctx.dernier;
  if (!d && ctx.compactions.length === 0) return <p className="note">Connu après le premier tour de Claude.</p>;
  const p = pourcent(d);
  return (
    <div className="kv">
      {d && (
        <>
          <span>Fenêtre</span>
          <span>
            {tokens(d.occupe)}
            {d.fenetre ? ` / ${tokens(d.fenetre)} · ${p} %` : ""}
          </span>
          <span>Dernier modèle</span>
          <span>{nomModele(d.modele)}</span>
        </>
      )}
      <span>Tours</span>
      <span>{ctx.tours}</span>
      <span>Entrée</span>
      <span>{tokens(ctx.entree)}</span>
      <span>Sortie</span>
      <span>{tokens(ctx.sortie)}</span>
      <span>Cache</span>
      <span>
        {tokens(ctx.cacheLu)} lus · {tokens(ctx.cacheCree)} écrits
      </span>
      {ctx.coutUsd !== null && (
        <>
          <span>Équivalent API</span>
          <span title="Indicatif : l'abonnement ne facture pas au token">{ctx.coutUsd.toFixed(2)} $</span>
        </>
      )}
      <span>Compactions</span>
      <span>
        {ctx.compactions.length === 0
          ? "aucune"
          : ctx.compactions
              .map((c) => `${hhmm(c.quand)} (${c.declencheur === "manual" ? "demandée" : "auto"}, ${tokens(c.avant)})`)
              .join(" · ")}
      </span>
    </div>
  );
}
