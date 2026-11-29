import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { hhmm } from "../labels";
import { titreGroupe } from "../sante";
import type { Alerte, Approval, EntreeJournal, Machine, Session } from "../types";
import { describeInput } from "./Thread";
import { useToast } from "./bits";

/* La coquille de la console : barre du haut (fil d'Ariane, recherche Ctrl K, demandes à valider),
   palette de commandes, tiroir des demandes à valider et journal des actions en bas de l'écran. */

export interface Miette {
  label: string;
  href?: string;
}

/** Le fil d'Ariane d'un écran, d'après sa route. */
export function miettes(route: string, machines: Machine[], sessions: Session[]): Miette[] {
  const nom = (id: string) => machines.find((m) => m.id === id)?.name ?? id;
  const [tete = "", id = "", onglet] = route.split("/");
  const racine: Miette = { label: "Vue d'ensemble", href: "#/ensemble" };
  switch (tete) {
    case "ensemble":
      return [{ label: "Vue d'ensemble" }];
    case "alertes":
      return [racine, { label: "Alertes" }];
    case "journal":
      return [racine, { label: "Journal des actions" }];
    case "env": {
      const out: Miette[] = [racine, { label: nom(id), href: `#/env/${id}` }];
      const onglets: Record<string, string> = {
        tableau: "Tableau de bord",
        taches: "Tâches",
        sessions: "Arbre des sessions",
        reseau: "Réseau",
        logiciels: "Logiciels",
        services: "Services",
        graphe: "Graphe et documentation",
        machines: "Machines",
        atelier: "Atelier",
      };
      if (onglet) out.push({ label: onglets[onglet] ?? onglet });
      return out;
    }
    case "parametres":
      return [
        racine,
        { label: "Paramètres" },
        { label: "Sécurité", href: "#/parametres/securite" },
        { label: onglet === "cles" ? "Clés SSH" : "Diagnostic" },
      ];
    case "session": {
      const s = sessions.find((x) => x.id === id);
      const out: Miette[] = [racine];
      if (s) out.push({ label: nom(s.machine_id), href: machines.some((m) => m.id === s.machine_id && m.kind === "serveur") ? `#/env/${s.machine_id}` : undefined });
      out.push({ label: s?.title ?? "Session" });
      return out;
    }
    case "terminal":
      return [racine, { label: nom(id), href: `#/machine/${id}` }, { label: "Terminal" }];
    case "machine": {
      const m = machines.find((x) => x.id === id);
      const srv = machines.find((x) => x.id === (m?.kind === "serveur" ? m.id : m?.parent_id));
      return [racine, ...(srv ? [{ label: srv.name, href: `#/env/${srv.id}` }] : []), { label: nom(id) }];
    }
    default: {
      const vues: Record<string, string> = {
        nouvelle: "Nouvelle session",
        arbre: "Arbre des sessions",
        machines: "Machines",
        catalogue: "Plugins et skills",
        "claude-remote": "Claude Remote",
      };
      return [racine, { label: vues[tete] ?? tete }];
    }
  }
}

export function TopBar({
  route,
  machines,
  sessions,
  aValider,
  onPalette,
  onValider,
}: {
  route: string;
  machines: Machine[];
  sessions: Session[];
  aValider: number;
  onPalette: () => void;
  onValider: () => void;
}) {
  const fil = miettes(route, machines, sessions);
  return (
    <div className="topbar">
      <nav className="crumbs" aria-label="Fil d'Ariane">
        {fil.map((m, i) => (
          <span key={i}>
            {i > 0 && <span className="sep" aria-hidden="true">/</span>}
            {m.href && i < fil.length - 1 ? <a href={m.href}>{m.label}</a> : <b>{m.label}</b>}
          </span>
        ))}
      </nav>
      <button type="button" className="search" onClick={onPalette}>
        Rechercher une machine, une session, une action…<kbd>Ctrl K</kbd>
      </button>
      <button type="button" className={`btn valider${aValider ? " on" : ""}`} onClick={onValider} title="Touche D">
        À valider <b>{aValider}</b>
      </button>
    </div>
  );
}

interface Choix {
  id: string;
  label: string;
  aide: string;
  href: string;
}

/** Tout ce qu'on peut ouvrir depuis Ctrl K : vues, machines (et leurs onglets), sessions. */
export function choixPalette(machines: Machine[], sessions: Session[]): Choix[] {
  const vues: Choix[] = [
    { id: "v-ensemble", label: "Vue d'ensemble", aide: "vue", href: "#/ensemble" },
    { id: "v-alertes", label: "Alertes", aide: "vue", href: "#/alertes" },
    { id: "v-journal", label: "Journal des actions", aide: "vue", href: "#/journal" },
    { id: "v-nouvelle", label: "Nouvelle session", aide: "action", href: "#/nouvelle" },
    { id: "v-machines", label: "Machines", aide: "vue", href: "#/machines" },
    { id: "v-arbre", label: "Arbre des sessions", aide: "vue", href: "#/arbre" },
    { id: "v-securite", label: "Diagnostic de sécurité", aide: "paramètres", href: "#/parametres/securite" },
    { id: "v-cles", label: "Clés SSH", aide: "paramètres", href: "#/parametres/securite/cles" },
    { id: "v-catalogue", label: "Plugins et skills", aide: "vue", href: "#/catalogue" },
  ];
  const mach = machines.flatMap((m): Choix[] => {
    const out: Choix[] = [];
    if (m.kind === "serveur")
      out.push(
        { id: `e-${m.id}`, label: m.name, aide: "cluster", href: `#/env/${m.id}` },
        { id: `g-${m.id}`, label: `Graphe de ${m.name}`, aide: "cluster", href: `#/env/${m.id}/graphe` },
      );
    if (m.ssh_target) {
      out.push({ id: `m-${m.id}`, label: m.name, aide: "machine", href: `#/machine/${m.id}` });
      out.push({ id: `t-${m.id}`, label: `Terminal sur ${m.name}`, aide: "terminal", href: `#/terminal/${m.id}` });
    }
    return out;
  });
  const sess = sessions.map((s) => ({ id: `s-${s.id}`, label: s.title, aide: "session", href: `#/session/${s.id}` }));
  return [...vues, ...mach, ...sess];
}

/** Garde les choix dont chaque mot tapé apparaît dans le libellé ou l'aide (sans accents ni casse). */
export function filtrer(choix: Choix[], texte: string): Choix[] {
  const plat = (x: string) => x.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const mots = plat(texte).split(/\s+/).filter(Boolean);
  return choix.filter((c) => mots.every((m) => plat(`${c.label} ${c.aide}`).includes(m)));
}

export function Palette({ machines, sessions, onClose }: { machines: Machine[]; sessions: Session[]; onClose: () => void }) {
  const [texte, setTexte] = useState("");
  const [i, setI] = useState(0);
  const liste = useMemo(() => filtrer(choixPalette(machines, sessions), texte).slice(0, 12), [machines, sessions, texte]);
  const ouvrir = (c: Choix | undefined) => {
    if (!c) return;
    location.hash = c.href;
    onClose();
  };
  return (
    <div className="overlay" onClick={onClose}>
      <div className="palette" role="dialog" aria-label="Recherche" onClick={(e) => e.stopPropagation()}>
        <input
          autoFocus
          value={texte}
          placeholder="Machine, session, vue…"
          aria-label="Rechercher"
          onChange={(e) => {
            setTexte(e.target.value);
            setI(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setI((x) => Math.min(x + 1, liste.length - 1));
            else if (e.key === "ArrowUp") setI((x) => Math.max(x - 1, 0));
            else if (e.key === "Enter") ouvrir(liste[i]);
            else if (e.key === "Escape") onClose();
            else return;
            e.preventDefault();
          }}
        />
        <ul role="listbox">
          {liste.length === 0 && <li className="note">Rien ne correspond.</li>}
          {liste.map((c, k) => (
            <li key={c.id} role="option" aria-selected={k === i}>
              <button type="button" onMouseEnter={() => setI(k)} onClick={() => ouvrir(c)}>
                <span className="t">{c.label}</span>
                <small>{c.aide}</small>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Ce que demande une demande d'accord, en une ligne. */
export function libelleAccord(a: Approval): string {
  const d = a.details;
  if (a.kind === "tool" || typeof d.tool === "string") {
    const quoi = describeInput(d.input);
    return `${String(d.tool ?? "outil")}${quoi ? ` · ${quoi}` : ""}`;
  }
  if (typeof d.title === "string") return `Lancer « ${d.title} »`;
  return a.kind;
}

/** Les demandes d'accord sans réponse, relues dès que la liste des demandes en attente change. */
export function useAccords(pending: Record<number, string>, enabled: boolean): [Approval[], () => void] {
  const [accords, setAccords] = useState<Approval[]>([]);
  const cles = Object.keys(pending).join(",");
  const relire = useCallback(() => {
    api
      .approvals(true)
      .then(setAccords)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (enabled) relire();
  }, [cles, enabled, relire]);
  return [accords, relire];
}

export function AValider({
  accords,
  sessions,
  machines,
  onDecided,
  onClose,
}: {
  accords: Approval[];
  sessions: Record<string, Session>;
  machines: Machine[];
  onDecided: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const decider = async (a: Approval, decision: "approved" | "denied") => {
    try {
      await api.decide(a.id, decision);
    } catch (e) {
      toast(String((e as Error).message));
    }
    onDecided();
  };
  return (
    <div className="overlay" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-label="Demandes à valider" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>À valider</h2>
          <button type="button" className="btn small" onClick={onClose}>
            Fermer
          </button>
        </div>
        <p className="note">Ce que Claude veut faire et qui modifie une machine. Rien ne part sans ta réponse.</p>
        {accords.length === 0 && <p className="empty">Rien à valider.</p>}
        {accords.map((a) => {
          const s = sessions[a.session_id];
          const m = machines.find((x) => x.id === s?.machine_id);
          return (
            <div key={a.id} className="confirm">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <a href={`#/session/${a.session_id}`} onClick={onClose}>
                  {s?.title ?? a.session_id}
                </a>
                <small className="note">
                  {m?.name ?? ""} · {hhmm(a.created_at)}
                </small>
              </div>
              <div className="tool">{libelleAccord(a)}</div>
              {typeof a.details.reason === "string" && <p className="note">{a.details.reason}</p>}
              <div className="row">
                <button type="button" className="btn primary small" onClick={() => void decider(a, "approved")}>
                  Autoriser
                </button>
                <button type="button" className="btn small" onClick={() => void decider(a, "denied")}>
                  Refuser
                </button>
              </div>
            </div>
          );
        })}
      </aside>
    </div>
  );
}

const STATUT: Record<EntreeJournal["statut"], [string, string]> = {
  en_cours: ["s-run", "en cours"],
  ok: ["s-done", "fait"],
  erreur: ["s-err", "échec"],
};

export function StatutTache({ statut }: { statut: EntreeJournal["statut"] }) {
  const [c, t] = STATUT[statut];
  return <span className={`pill ${c}`}>{t}</span>;
}

/** Le journal des actions, en bas de l'écran : les actions en cours et les dernières finies. */
export function Taches({ journal, machines }: { journal: EntreeJournal[]; machines: Machine[] }) {
  const [ouvert, setOuvert] = useState(false);
  const [detail, setDetail] = useState<number | null>(null);
  const enCours = journal.filter((e) => e.statut === "en_cours").length;
  const echecs = journal.filter((e) => e.statut === "erreur").length;
  const precedent = useRef(enCours);
  useEffect(() => {
    if (enCours > precedent.current) setOuvert(true); // une action vient de partir : on la montre
    precedent.current = enCours;
  }, [enCours]);
  const nom = (id: string) => machines.find((m) => m.id === id)?.name ?? id;
  const choisie = journal.find((e) => e.id === detail);
  return (
    <section className={`tray${ouvert ? " open" : ""}`} aria-label="Actions">
      <button type="button" className="tray-h" onClick={() => setOuvert((o) => !o)} aria-expanded={ouvert}>
        <b>Actions</b>
        {enCours > 0 && <span className="pill s-run">{enCours} en cours</span>}
        {echecs > 0 && <span className="pill s-err">{echecs} en échec</span>}
        {journal[0] && (
          <span className="note t">
            Dernière : {journal[0].action} sur {nom(journal[0].machine_id)} · {hhmm(journal[0].ts)}
          </span>
        )}
        <a href="#/journal" onClick={(e) => e.stopPropagation()}>
          Tout le journal
        </a>
      </button>
      {ouvert && (
        <div className="tray-b">
          {journal.length === 0 && <p className="note">Aucune action lancée pour l'instant.</p>}
          <table className="tasks">
            <tbody>
              {journal.slice(0, 8).map((e) => (
                <tr key={e.id} className={detail === e.id ? "sel" : undefined} onClick={() => setDetail(detail === e.id ? null : e.id)}>
                  <td className="mono">{hhmm(e.ts)}</td>
                  <td>{e.action}</td>
                  <td className="mono">{nom(e.machine_id)}</td>
                  <td className="mono">{e.qui}</td>
                  <td>
                    <StatutTache statut={e.statut} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {choisie && <pre className="logs">{choisie.sortie || "(pas de sortie)"}</pre>}
        </div>
      )}
    </section>
  );
}

/** Ouvre une session Claude sur la machine d'une alerte, pour en trouver la cause. */
export function useDemanderAClaude(machines: Machine[], onCreated: (s: Session) => void) {
  const toast = useToast();
  return useCallback(
    async (groupe: Alerte[]) => {
      const [a] = groupe;
      if (!a) return;
      const nom = (id: string) => machines.find((x) => x.id === id)?.name ?? id;
      // Plusieurs machines d'un même cluster : la session tourne sur leur serveur, qui les joint en SSH.
      const parents = new Set(groupe.map((x) => machines.find((m) => m.id === x.machine_id)?.parent_id ?? x.machine_id));
      const [seul] = parents;
      const cible = groupe.length > 1 && parents.size === 1 && seul && machines.some((m) => m.id === seul) ? seul : a.machine_id;
      const sur = groupe.length > 1 ? groupe.map((x) => nom(x.machine_id)).join(", ") : nom(a.machine_id);
      try {
        const s = await api.create({
          kind: "independent",
          machine_id: cible,
          title: groupe.length > 1 ? `${titreGroupe(groupe)} (${groupe.length} machines)` : a.titre,
          prompt:
            `Alerte sur ${sur} : ${groupe.length > 1 ? titreGroupe(groupe) : a.titre}${a.detail ? ` (${a.detail})` : ""}.\n` +
            "Regarde ce qui se passe, explique la cause en quelques lignes et propose une correction. " +
            "Ne modifie rien sans mon accord.",
        });
        onCreated(s);
      } catch (e) {
        toast(String((e as Error).message));
      }
    },
    [machines, onCreated, toast],
  );
}
