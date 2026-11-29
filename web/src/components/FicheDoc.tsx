import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { machineType } from "../labels";
import { octets } from "../sante";
import type { Atelier, AtelierItem, EtatMachine, Machine, MembreEquipe, Services, Session } from "../types";
import { useEquipe } from "./Equipe";
import { GrapheTab } from "./GrapheTab";
import { useToast } from "./bits";

/* « Graphe et documentation » d'une machine : ce qu'elle est et ce qu'elle fait, en résumé (sans métriques), puis
   tout ce que Claude a gardé sur elle : son CLAUDE.md, la mémoire de Claude Code sur la machine et celle de
   l'équipe Claude de son serveur. */

type Lecture<T> = { ok: true; v: T } | { ok: false; erreur: string } | null;

function useLecture<T>(lire: () => Promise<T>, cle: string): Lecture<T> {
  const [l, setL] = useState<Lecture<T>>(null);
  useEffect(() => {
    let vivant = true;
    setL(null);
    lire().then(
      (v) => vivant && setL({ ok: true, v }),
      (e: Error) => vivant && setL({ ok: false, erreur: e.message }),
    );
    return () => {
      vivant = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cle]);
  return l;
}

function Attente<T>({ l, children }: { l: Lecture<T>; children: (v: T) => React.ReactNode }) {
  if (l === null) return <p className="note">Lecture…</p>;
  if (!l.ok) return <p className="note">Lecture impossible : {l.erreur}</p>;
  return <>{children(l.v)}</>;
}

/** Les comptes rendus (sections « ## ») d'une mémoire d'équipe qui parlent de `nom`. */
export function sectionsSur(memoire: string, nom: string): string[] {
  const bas = nom.toLowerCase();
  return memoire
    .split(/\n(?=## )/)
    .map((s) => s.trim())
    .filter((s) => s && s.toLowerCase().includes(bas));
}

/** Ce que fait la machine : ses services reconnus, ses conteneurs, ce qui écoute sur un port. */
function CeQuiTourne({ services, etat }: { services: Lecture<Services>; etat: EtatMachine | undefined }) {
  const ports = [...new Set((etat?.systeme?.ports ?? []).map((p) => p.processus).filter((p): p is string => !!p))];
  return (
    <Attente l={services}>
      {(s) => {
        const connus = s.services.filter((x) => x.connu);
        const autres = s.services.filter((x) => !x.connu && x.actif === "active" && x.etat === "enabled");
        if (!connus.length && !s.conteneurs.length && !ports.length && !autres.length)
          return <p className="note">Rien de notable ne tourne dessus.</p>;
        return (
          <ul className="checks">
            {connus.map((x) => (
              <li key={x.nom}>
                <b>{x.connu}</b> <span className="note mono">{x.nom}</span>
                {x.actif !== "active" && <span className="note"> · {x.actif}</span>}
              </li>
            ))}
            {s.conteneurs.map((c) => (
              <li key={`${c.moteur}/${c.nom}`}>
                <b>{c.nom}</b> <span className="note">conteneur {c.moteur} · {c.image}</span>
              </li>
            ))}
            {ports.length > 0 && (
              <li>
                En écoute : <span className="mono">{ports.join(", ")}</span>
              </li>
            )}
            {autres.length > 0 && (
              <li>
                <details>
                  <summary className="note">{autres.length} autres services actifs au démarrage</summary>
                  <p className="mono note">{autres.map((x) => x.nom.replace(/\.service$/, "")).join(" · ")}</p>
                </details>
              </li>
            )}
          </ul>
        );
      }}
    </Attente>
  );
}

function Presentation({ machine, machines, etat, services, atelier }: {
  machine: Machine;
  machines: Machine[];
  etat: EtatMachine | undefined;
  services: Lecture<Services>;
  atelier: Lecture<Atelier>;
}) {
  const s = etat?.systeme;
  const parent = machines.find((m) => m.id === machine.parent_id);
  const noeuds = machines.filter((m) => m.parent_id === machine.id);
  return (
    <section className="bloc">
      <h2>Présentation</h2>
      <dl className="kv">
        <dt>Rôle</dt>
        <dd>
          {machineType(machine)}
          {parent && (
            <>
              {" "}
              de <a href={`#/env/${parent.id}/graphe`}>{parent.name}</a>
            </>
          )}
          {noeuds.length > 0 && (
            <>
              {" "}
              · relais de{" "}
              {noeuds.map((n, i) => (
                <span key={n.id}>
                  {i > 0 && ", "}
                  <a href={`#/machine/${n.id}/documentation`}>{n.name}</a>
                </span>
              ))}
            </>
          )}
        </dd>
        <dt>Accès</dt>
        <dd className="mono">{machine.ssh_target ?? "–"}</dd>
        {s ? (
          <>
            <dt>Système</dt>
            <dd>
              {s.os} · noyau {s.noyau}
            </dd>
            <dt>Matériel</dt>
            <dd>
              {s.coeurs} cœurs · {octets(s.memoire_totale_ko * 1024)} de mémoire
              {s.gpus.map((g) => ` · ${g.nom} (${octets(g.memoire_totale_mio * 1048576)})`).join("")}
            </dd>
            <dt>Disques</dt>
            <dd>{s.disques.map((d) => `${d.point} ${octets(d.taille_ko * 1024)} (${d.type})`).join(" · ") || "–"}</dd>
            <dt>Réseau</dt>
            <dd className="mono">
              {s.interfaces
                .filter((i) => i.adresses.length)
                .map((i) => `${i.nom} ${i.adresses.join(", ")}`)
                .join(" · ") || "–"}
            </dd>
            {Object.keys(s.logiciels).length > 0 && (
              <>
                <dt>Logiciels</dt>
                <dd className="mono">
                  {Object.entries(s.logiciels)
                    .map(([n, v]) => `${n} ${v}`)
                    .join(" · ")}
                </dd>
              </>
            )}
          </>
        ) : (
          <>
            <dt>Système</dt>
            <dd className="note">pas encore relevée</dd>
          </>
        )}
        {atelier?.ok && (atelier.v.agents.length > 0 || atelier.v.skills.length > 0) && (
          <>
            <dt>Claude</dt>
            <dd>
              {atelier.v.agents.length > 0 && `agents : ${atelier.v.agents.map((a) => a.nom).join(", ")}`}
              {atelier.v.agents.length > 0 && atelier.v.skills.length > 0 && " · "}
              {atelier.v.skills.length > 0 && `skills : ${atelier.v.skills.map((a) => a.nom).join(", ")}`}
            </dd>
          </>
        )}
      </dl>
      <h3>Ce qu'elle fait</h3>
      <CeQuiTourne services={services} etat={etat} />
    </section>
  );
}

function Fichier({ titre, contenu, ouvert = false }: { titre: string; contenu: string; ouvert?: boolean }) {
  return (
    <details className="doc" open={ouvert}>
      <summary>
        <b className="mono">{titre}</b>
      </summary>
      <pre className="doc-texte">{contenu.trim()}</pre>
    </details>
  );
}

/** Le MEMORY.md (l'index) d'abord, puis les fichiers dans l'ordre. */
function trier(fichiers: AtelierItem[]): AtelierItem[] {
  const index = (f: AtelierItem) => (f.nom.endsWith("/MEMORY.md") ? 0 : 1);
  return [...fichiers].sort((a, b) => index(a) - index(b) || a.nom.localeCompare(b.nom));
}

function MemoireEquipe({ machine, serveur, equipe }: { machine: Machine; serveur: Machine; equipe: MembreEquipe[] }) {
  const membres = equipe.filter((m) => m.serveur_id === serveur.id);
  const surLui = machine.id === serveur.id;
  const blocs = membres.flatMap((m) => {
    const parties = surLui
      ? [m.contexte.trim() && `Contexte donné :\n${m.contexte.trim()}`, m.memoire.trim()].filter(Boolean)
      : sectionsSur(m.memoire, machine.name);
    return parties.length ? [{ titre: `Claude ${m.titre}`, texte: parties.join("\n\n") }] : [];
  });
  return (
    <>
      <h3>Équipe Claude de {serveur.name}</h3>
      {blocs.length === 0 ? (
        <p className="note">
          {surLui ? "Aucune session dédiée close pour l'instant." : `Aucun compte rendu de l'équipe ne parle de ${machine.name}.`}
        </p>
      ) : (
        blocs.map((b) => <Fichier key={b.titre} titre={b.titre} contenu={b.texte} />)
      )}
    </>
  );
}

function Documentation({ machine, serveur, atelier, memoire, equipe, onCreated }: {
  machine: Machine;
  serveur: Machine;
  atelier: Lecture<Atelier>;
  memoire: Lecture<AtelierItem[]>;
  equipe: MembreEquipe[];
  onCreated: (s: Session) => void;
}) {
  const toast = useToast();
  const rediger = async () => {
    try {
      onCreated(
        await api.askAtelier(
          machine.id,
          "documentation",
          null,
          `Rédige (ou complète) la présentation de cette machine (${machine.name}) : son rôle, son matériel, ses logiciels, ` +
            "les services qui y tournent et à quoi ils servent, ce qui en dépend. Examine-la en lecture seule, sans métriques.",
        ),
      );
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="bloc">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2>Documentation et mémoire de Claude</h2>
        <span className="row">
          <a className="btn small" href={`#/env/${serveur.id}/atelier`}>
            Modifier
          </a>
          <button type="button" className="btn small primary" onClick={() => void rediger()}>
            ✳ Faire rédiger par Claude
          </button>
        </span>
      </div>
      <h3>CLAUDE.md de la machine</h3>
      <Attente l={atelier}>
        {(a) =>
          a.documentation.trim() ? (
            <Fichier titre="~/.claude/CLAUDE.md" contenu={a.documentation} ouvert />
          ) : (
            <p className="note">Pas encore de documentation : « Faire rédiger par Claude » la crée.</p>
          )
        }
      </Attente>
      <h3>Mémoire de Claude Code sur la machine</h3>
      <Attente l={memoire}>
        {(fichiers) =>
          fichiers.length ? (
            trier(fichiers).map((f) => <Fichier key={f.nom} titre={f.nom} contenu={f.contenu} />)
          ) : (
            <p className="note">Claude Code n'a rien mémorisé sur cette machine.</p>
          )
        }
      </Attente>
      <MemoireEquipe machine={machine} serveur={serveur} equipe={equipe} />
    </section>
  );
}

interface Props {
  machine: Machine;
  machines: Machine[];
  etats: Record<string, EtatMachine>;
  onCreated: (s: Session) => void;
}

/** La présentation et la documentation, puis le graphe (le cluster pour un serveur, la machine seule pour un nœud). */
export function FicheDoc({ machine, machines, etats, onCreated }: Props) {
  const serveur = machines.find((m) => m.id === machine.parent_id) ?? machine;
  const membres = useMemo(
    () => (machine.id === serveur.id ? [machine, ...machines.filter((m) => m.parent_id === machine.id)] : [machine]),
    [machine, serveur.id, machines],
  );
  const [equipe] = useEquipe();
  const skills = useMemo(
    () => (machine.id === serveur.id ? equipe.filter((m) => m.serveur_id === serveur.id).flatMap((m) => m.skills) : []),
    [equipe, machine.id, serveur.id],
  );
  const services = useLecture(() => api.services(machine.id), machine.id);
  const atelier = useLecture(() => api.atelier(machine.id), machine.id);
  const memoire = useLecture(() => api.memoire(machine.id), machine.id);
  return (
    <>
      <div className="cols2">
        <Presentation machine={machine} machines={machines} etat={etats[machine.id]} services={services} atelier={atelier} />
        <Documentation machine={machine} serveur={serveur} atelier={atelier} memoire={memoire} equipe={equipe} onCreated={onCreated} />
      </div>
      <GrapheTab membres={membres} etats={etats} skills={skills} equipeId={serveur.id} onCreated={onCreated} />
    </>
  );
}
