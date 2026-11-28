import { useEffect, useMemo, useRef, useState } from "react";
import { environnements } from "../environnements";
import { machineColor } from "../labels";
import type { Machine, Session } from "../types";
import { ThemeToggle } from "./ThemeToggle";

interface Props {
  route: string;
  env: string | undefined;
  machines: Machine[];
  sessions: Session[];
}

const TITRES: Record<string, string> = {
  env: "Environnement",
  machines: "Topologie",
  arbre: "Sessions",
  session: "Sessions",
  nouvelle: "Nouvelle session",
  terminal: "Terminal de secours",
  ensemble: "Vue d'ensemble",
  catalogue: "Plugins et skills",
  design: "Système de design",
};
const PARTOUT = new Set(["ensemble", "catalogue", "design"]);

interface Commande {
  href: string;
  texte: string;
  type: string;
}

/** Barre du haut de la maquette : fil d'Ariane, « Aller à… » (Ctrl K) et thème. */
export function Topbar({ route, env, machines, sessions }: Props) {
  const [ouvert, setOuvert] = useState(false);
  const ecran = route.split("/")[0] ?? "";
  const courant = machines.find((m) => m.id === env);
  const session = ecran === "session" ? sessions.find((s) => s.id === route.split("/")[1]) : undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOuvert((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="topbar">
      <nav className="crumbs" aria-label="Fil d'Ariane">
        {PARTOUT.has(ecran) ? (
          <span>Partout</span>
        ) : (
          courant && (
            <a href={`#/env/${courant.id}`} className="row" style={{ gap: 6, color: "inherit", textDecoration: "none" }}>
              <span className="sdot" style={{ ["--c" as string]: machineColor(machines, courant.id), width: 8, height: 8 }} />
              {courant.name}
            </a>
          )
        )}
        <span aria-hidden="true">/</span>
        {session ? (
          <>
            <a href="#/arbre" style={{ color: "inherit", textDecoration: "none" }}>
              Sessions
            </a>
            <span aria-hidden="true">/</span>
            <b>{session.title}</b>
          </>
        ) : (
          <b>{TITRES[ecran] ?? "Nouvelle session"}</b>
        )}
      </nav>
      <button type="button" className="search" onClick={() => setOuvert(true)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <span style={{ flex: 1, textAlign: "left" }}>Aller à…</span>
        <span className="kbd">Ctrl K</span>
      </button>
      <ThemeToggle />
      {ouvert && <Palette env={env} machines={machines} sessions={sessions} onClose={() => setOuvert(false)} />}
    </div>
  );
}

/** Palette de commandes : écrans, environnements et sessions, au clavier. */
function Palette({ env, machines, sessions, onClose }: { env: string | undefined; machines: Machine[]; sessions: Session[]; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const entree = useRef<HTMLInputElement>(null);
  useEffect(() => entree.current?.focus(), []);

  const toutes = useMemo<Commande[]>(() => {
    const c: Commande[] = [];
    if (env) c.push({ href: `#/env/${env}`, texte: "Environnement", type: "écran" });
    c.push(
      { href: "#/machines", texte: "Topologie", type: "écran" },
      { href: "#/arbre", texte: "Sessions", type: "écran" },
      { href: "#/nouvelle", texte: "Nouvelle session", type: "action" },
      { href: "#/machines/ajout", texte: "Ajouter une machine", type: "action" },
      { href: "#/ensemble", texte: "Vue d'ensemble", type: "écran" },
      { href: "#/catalogue", texte: "Plugins et skills", type: "écran" },
      { href: "#/design", texte: "Système de design", type: "écran" },
    );
    for (const e of environnements(machines)) c.push({ href: `#/env/${e.machine.id}`, texte: e.machine.name, type: "environnement" });
    for (const s of sessions) c.push({ href: `#/session/${s.id}`, texte: s.title, type: "session" });
    return c;
  }, [env, machines, sessions]);
  const liste = toutes.filter((c) => c.texte.toLowerCase().includes(q.toLowerCase()));

  const aller = (c: Commande | undefined) => {
    if (!c) return;
    location.hash = c.href;
    onClose();
  };

  return (
    <div className="cmdk-wrap open" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmdk" role="dialog" aria-label="Palette de commandes">
        <input
          ref={entree}
          value={q}
          placeholder="Rechercher un écran, un serveur, une session…"
          autoComplete="off"
          aria-label="Rechercher"
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") setI((x) => Math.min(x + 1, liste.length - 1));
            else if (e.key === "ArrowUp") setI((x) => Math.max(x - 1, 0));
            else if (e.key === "Enter") aller(liste[i]);
            else return;
            e.preventDefault();
          }}
        />
        <ul role="listbox" aria-label="Résultats">
          {liste.length === 0 && <li className="muted">Aucun résultat</li>}
          {liste.map((c, n) => (
            <li key={`${c.href}-${n}`} role="option" aria-selected={n === i} className={n === i ? "on" : undefined} onMouseEnter={() => setI(n)} onClick={() => aller(c)}>
              {c.texte}
              <small>{c.type}</small>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
