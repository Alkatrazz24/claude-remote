import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../api";
import { machineColor } from "../labels";
import type { Inventaire, Machine, Securite, Session } from "../types";
import { ClesView } from "./ClesView";
import { Pill, useToast } from "./bits";
import { machineOrder } from "./MachinesView";

export type SecuriteTab = "diagnostic" | "cles";
const TABS: [SecuriteTab, string][] = [
  ["diagnostic", "Diagnostic par Claude"],
  ["cles", "Clés SSH"],
];
const TITRE_DIAGNOSTIC = "Diagnostic sécurité · ";

/** Paramètres › Sécurité : le diagnostic d'une machine par Claude (surtout du poste), et les clés SSH. */
export function SecuriteView({
  machines,
  sessions,
  tab,
  onCreated,
}: {
  machines: Machine[];
  sessions: Session[];
  tab: SecuriteTab;
  onCreated: (s: Session) => void;
}) {
  return (
    <div className="pad">
      <div className="head">
        <div>
          <h1>Sécurité</h1>
          <p className="note">
            Les clés SSH de l'app et de tes machines, et un diagnostic par Claude : fuites, secrets exposés, permissions, ports,
            clés SSH. Claude lit et explique ; il ne modifie rien sans ton accord.
          </p>
        </div>
      </div>
      <nav className="tabs" aria-label="Sécurité">
        {TABS.map(([t, label]) => (
          <a key={t} href={`#/parametres/securite/${t}`} aria-current={tab === t ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {tab === "cles" ? <ClesView machines={machines} /> : <Diagnostic machines={machines} sessions={sessions} onCreated={onCreated} />}
    </div>
  );
}

/** La machine proposée d'abord : le poste (nœud de contact), sinon la première. */
const parDefaut = (machines: Machine[]) => (machines.find((m) => m.role === "contact") ?? machines[0])?.id ?? "";

function Diagnostic({ machines, sessions, onCreated }: { machines: Machine[]; sessions: Session[]; onCreated: (s: Session) => void }) {
  const toast = useToast();
  const [offre, setOffre] = useState<Securite | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [machineId, setMachineId] = useState(() => parDefaut(machines));
  const [choix, setChoix] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [envoi, setEnvoi] = useState(false);

  useEffect(() => {
    api.securite().then(
      (s) => {
        setOffre(s);
        setChoix(new Set(s.verifications.map((v) => v.id)));
      },
      (e: Error) => setErreur(e.message),
    );
  }, []);
  useEffect(() => {
    if (!machines.some((m) => m.id === machineId)) setMachineId(parDefaut(machines));
  }, [machines, machineId]);

  const passes = useMemo(
    () =>
      sessions
        .filter((s) => s.title.startsWith(TITRE_DIAGNOSTIC))
        .sort((a, b) => (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at)),
    [sessions],
  );

  function basculer(id: string) {
    setChoix((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  function lancer(e: FormEvent) {
    e.preventDefault();
    if (!offre || choix.size === 0 || !machineId) return;
    setEnvoi(true);
    const ordre = offre.verifications.map((v) => v.id).filter((id) => choix.has(id));
    api.diagnostic(machineId, ordre, message.trim() || undefined).then(
      (s) => {
        setMessage("");
        onCreated(s);
      },
      (err: Error) => {
        setEnvoi(false);
        toast(err.message);
      },
    );
  }

  if (machines.length === 0) return <p className="empty">Ajoute d'abord une machine.</p>;
  const machine = machines.find((m) => m.id === machineId);
  return (
    <>
      {erreur && <p className="mnote err">{erreur}</p>}
      <form className="bloc" aria-label="Lancer un diagnostic" onSubmit={lancer}>
        <h2>Est-ce que tout est bien sécurisé ?</h2>
        <label className="row">
          <span>Machine</span>
          <select value={machineId} onChange={(e) => setMachineId(e.target.value)} aria-label="Machine à diagnostiquer">
            {machineOrder(machines).map(({ machine: m, depth }) => (
              <option key={m.id} value={m.id}>
                {"  ".repeat(depth)}
                {m.role === "contact" ? `${m.name} (ton poste)` : m.name}
              </option>
            ))}
          </select>
        </label>
        {machine?.role === "contact" && (
          <p className="note">
            Ton poste est la machine la plus exposée : navigateur, dépôts de code, et les clés SSH qui ouvrent toutes les autres.
          </p>
        )}
        {offre && (
          <ul className="checks verifs">
            {offre.verifications.map((v) => (
              <li key={v.id}>
                <label>
                  <input type="checkbox" checked={choix.has(v.id)} onChange={() => basculer(v.id)} /> <b>{v.titre}</b>
                </label>
                <span className="note">{v.detail}</span>
              </li>
            ))}
          </ul>
        )}
        <textarea
          rows={2}
          value={message}
          maxLength={4000}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Précisions pour Claude (facultatif) : un dossier à regarder en particulier, un doute…"
          aria-label="Précisions pour Claude"
        />
        <div className="row">
          <button className="btn primary" type="submit" disabled={!offre || choix.size === 0 || envoi}>
            {envoi ? "Ouverture…" : "Lancer le diagnostic"}
          </button>
          <span className="note">Une session s'ouvre sur la machine ; tu y suis Claude et réponds à ses demandes.</span>
        </div>
      </form>
      <section className="bloc" aria-label="Garde-fous du diagnostic">
        <h2>Ce que Claude s'interdit</h2>
        <ul className="note">
          <li>Rien n'est modifié sans ton accord : chaque commande qui change quelque chose passe par « À valider ».</li>
          <li>Aucun secret n'est recopié : chemin, type et 4 caractères au plus.</li>
          <li>Le contenu d'une clé privée n'est jamais lu sans ton accord : son type et son empreinte suffisent.</li>
          <li>Les identifiants de Claude Code et le dossier ~/.claude restent hors d'atteinte.</li>
        </ul>
      </section>
      {offre && machine && <Outils machine={machine} offre={offre} />}
      <section className="bloc" aria-label="Diagnostics précédents">
        <h2>Diagnostics précédents</h2>
        {passes.length === 0 ? (
          <p className="note">Aucun diagnostic pour l'instant.</p>
        ) : (
          <ul className="checks">
            {passes.map((s) => (
              <li key={s.id}>
                <span className="mdot" style={{ background: machineColor(machines, s.machine_id) }} />
                <a href={`#/session/${s.id}`}>{s.title.slice(TITRE_DIAGNOSTIC.length)}</a>
                <Pill status={s.status} />
                <span className="note">{new Date(s.updated_at ?? s.created_at).toLocaleString("fr-FR")}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** L'agent et les skills de sécurité sur la machine choisie : présents, ou à installer d'un clic. */
function Outils({ machine, offre }: { machine: Machine; offre: Securite }) {
  const toast = useToast();
  const [inv, setInv] = useState<Inventaire | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [tour, setTour] = useState(0);
  const [pose, setPose] = useState(false);

  useEffect(() => {
    setInv(null);
    setErreur(null);
    api.inventaire(machine.id).then(setInv, (e: Error) => setErreur(e.message));
  }, [machine.id, tour]);

  const elements: ["agents" | "skills", string][] = [["agents", offre.agent], ...offre.skills.map((s): ["skills", string] => ["skills", s])];
  const present = (genre: "agents" | "skills", nom: string) => !!inv?.[genre].some((i) => i.nom === nom && i.dossier === "~");
  const manquants = elements.filter(([g, n]) => !present(g, n));

  async function installer() {
    setPose(true);
    try {
      for (const [genre, nom] of manquants) {
        const [r] = await api.installer(genre, nom, [machine.id], null);
        if (!r?.ok) throw new Error(`${nom} : ${r?.erreur ?? "échec"}`);
      }
      toast(`Agent et skills de sécurité installés sur ${machine.name}`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setPose(false);
      setTour((t) => t + 1);
    }
  }

  return (
    <section className="bloc" aria-label="Agent et skills de sécurité">
      <h2>Agent et skills de sécurité sur {machine.name}</h2>
      <p className="note">
        Ils viennent de la sélection claude-remote (Plugins et skills). Sans eux, Claude suit les consignes du diagnostic ; avec eux,
        il a les commandes prêtes pour Linux, macOS et Windows.
      </p>
      {erreur && <p className="mnote err">{erreur}</p>}
      {!inv && !erreur && <p className="note">Lecture de ce qui est installé…</p>}
      {inv && (
        <>
          <ul className="checks">
            {elements.map(([g, n]) => (
              <li key={`${g}/${n}`}>
                <span className="mono">{n}</span>
                <span className="note">{g === "agents" ? "agent" : "skill"}</span>
                <span className={`pill ${present(g, n) ? "s-done" : "s-wait"}`}>{present(g, n) ? "installé" : "absent"}</span>
              </li>
            ))}
          </ul>
          {manquants.length > 0 && (
            <div className="row">
              <button className="btn small" type="button" disabled={pose} onClick={() => void installer()}>
                {pose ? "Installation…" : `Installer sur ${machine.name}`}
              </button>
              <span className="note">Copie {manquants.length === 1 ? "le fichier" : "les fichiers"} dans le ~/.claude du compte de la machine.</span>
            </div>
          )}
        </>
      )}
    </section>
  );
}
