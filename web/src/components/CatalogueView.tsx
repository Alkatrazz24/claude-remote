import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../api";
import type { Catalogue, GenreCatalogue, Inventaire, Machine, ResultatInstallation, Session } from "../types";
import { AgentsTab } from "./AgentsTab";
import { useToast } from "./bits";
import { clusterGroups } from "./MachinesView";

export type CatalogueTab = "banque" | "installe" | "agents";
const TABS: [CatalogueTab, string][] = [
  ["banque", "Catalogue"],
  ["installe", "Où c'est installé"],
  ["agents", "Agents communs et variantes"],
];
const GENRES: [GenreCatalogue | "tout", string][] = [
  ["tout", "Tout"],
  ["skills", "Skills"],
  ["agents", "Agents"],
  ["plugins", "Plugins"],
];
const SINGULIER: Record<GenreCatalogue, string> = { skills: "skill", agents: "agent", plugins: "plugin" };
const NOM = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Un élément installable : une skill ou un agent du catalogue de l'app, ou un plugin d'un marché. */
export interface Item {
  genre: GenreCatalogue;
  nom: string;
  description: string;
  version: string | null;
  source: string;
}

export function items(cat: Catalogue): Item[] {
  return [
    ...cat.elements.map(({ genre, nom, description, version, source }) => ({ genre, nom, description, version, source })),
    ...cat.plugins.map((p) => ({ genre: "plugins" as const, nom: p.id, description: p.description, version: p.version, source: p.marche ?? "marché" })),
  ];
}

interface Props {
  machines: Machine[];
  tab: CatalogueTab;
  onCreated: (s: Session) => void;
}

/** « Plugins et skills » : tout ce qui peut s'installer, sa version, et où c'est installé. */
export function CatalogueView({ machines, tab, onCreated }: Props) {
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const recharger = () =>
    api.catalogue().then(
      (c) => {
        setCat(c);
        setErreur(null);
      },
      (e: Error) => setErreur(e.message),
    );
  useEffect(() => {
    void recharger();
  }, []);

  return (
    <div className="pad">
      <div className="head">
        <div>
          <h1>Plugins et skills</h1>
          <p className="note">
            Tout ce qui peut s'installer, avec sa version et l'endroit où il est installé. Installe-le sur plusieurs machines d'un coup ; pour
            modifier ce qu'a un serveur, va dans son environnement.
          </p>
        </div>
      </div>
      <nav className="tabs" aria-label="Plugins et skills">
        {TABS.map(([t, label]) => (
          <a key={t} href={`#/catalogue/${t}`} aria-current={tab === t ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {erreur && <p className="mnote err">{erreur}</p>}
      {!cat && !erreur && tab !== "agents" && <p className="empty">Lecture du catalogue…</p>}
      {cat && tab === "banque" && <Banque cat={cat} machines={machines} onChanged={recharger} />}
      {cat && tab === "installe" && <OuInstalle cat={cat} machines={machines} />}
      {tab === "agents" && <AgentsTab machines={machines} onCreated={onCreated} />}
    </div>
  );
}

function Banque({ cat, machines, onChanged }: { cat: Catalogue; machines: Machine[]; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [filtre, setFiltre] = useState<GenreCatalogue | "tout">("tout");
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<Item | null>(null);
  const [ajout, setAjout] = useState(false);
  const [edite, setEdite] = useState<{ genre: "skills" | "agents"; nom: string; contenu: string } | null>(null);

  const tous = useMemo(() => items(cat), [cat]);
  const liste = tous.filter(
    (i) => (filtre === "tout" || i.genre === filtre) && (!q || `${i.nom} ${i.description}`.toLowerCase().includes(q.toLowerCase())),
  );

  async function agir(action: () => Promise<unknown>, ok: string) {
    try {
      await action();
      toast(ok);
      await onChanged();
    } catch (e) {
      toast((e as Error).message);
    }
  }

  return (
    <>
      <div className="bank-bar">
        <label className="sr" htmlFor="cat-q">
          Rechercher
        </label>
        <input id="cat-q" placeholder="Rechercher un skill, un agent ou un plugin…" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
        <div className="row" role="group" aria-label="Genre">
          {GENRES.map(([g, label]) => (
            <button key={g} type="button" className="fchip" aria-pressed={filtre === g} onClick={() => setFiltre(g)}>
              {label}
            </button>
          ))}
        </div>
        <button className="btn primary" type="button" onClick={() => setAjout((a) => !a)} aria-expanded={ajout}>
          {ajout ? "Fermer" : "Ajouter au catalogue"}
        </button>
      </div>
      {ajout && <Ajout machines={machines} onDone={() => void onChanged()} />}
      {cat.erreur_plugins && (
        <p className="note">Plugins des marchés indisponibles : {cat.erreur_plugins}. Les skills et agents restent installables.</p>
      )}
      {pick && <Installer item={pick} machines={machines} onClose={() => setPick(null)} />}
      {edite && (
        <form
          className="addm editeur"
          aria-label={`Modifier ${edite.nom}`}
          onSubmit={(e) => {
            e.preventDefault();
            void agir(() => api.saveCatalogue(edite.genre, edite.nom, edite.contenu), `${edite.nom} enregistré`).then(() => setEdite(null));
          }}
        >
          <label>
            {edite.genre === "skills" ? "SKILL.md" : "Agent"} · {edite.nom}
            <textarea rows={14} className="mono" value={edite.contenu} onChange={(e) => setEdite({ ...edite, contenu: e.target.value })} />
          </label>
          <p className="note">La version et la description se lisent dans l'en-tête (version:, description:). Les machines gardent l'ancienne jusqu'à ce que tu réinstalles.</p>
          <div className="acts">
            <button className="btn primary" type="submit">
              Enregistrer
            </button>
            <button className="btn ghost" type="button" onClick={() => setEdite(null)}>
              Annuler
            </button>
          </div>
        </form>
      )}
      <div className="bank">
        {liste.map((i, n) => {
          const el = i.genre !== "plugins" ? cat.elements.find((e) => e.genre === i.genre && e.nom === i.nom) : undefined;
          return (
            <article className="bcard" key={`${i.genre}/${i.nom}`} style={{ ["--i" as string]: Math.min(n, 12) }} aria-label={`${SINGULIER[i.genre]} ${i.nom}`}>
              <div className="top">
                <span className={`bico ${i.genre}`} aria-hidden="true">
                  {i.genre === "skills" ? "S" : i.genre === "agents" ? "A" : "P"}
                </span>
                <div>
                  <b className="mono">{i.nom}</b>
                  <div className="row small">
                    <span className="kind">{SINGULIER[i.genre]}</span>
                    <span className="note">{i.source}</span>
                    {i.version && <span className="note mono">v{i.version}</span>}
                  </div>
                </div>
              </div>
              <p>{i.description || <span className="note">Sans description.</span>}</p>
              <div className="acts">
                <button className="btn small primary" type="button" onClick={() => setPick(i)}>
                  Installer…
                </button>
                {el && (
                  <>
                    <button className="btn small" type="button" onClick={() => setEdite({ genre: el.genre, nom: el.nom, contenu: el.contenu })}>
                      Modifier
                    </button>
                    <button
                      className="btn small ghost"
                      type="button"
                      aria-label={`Retirer ${el.nom} du catalogue`}
                      onClick={() => void agir(() => api.deleteCatalogue(el.genre, el.nom), `${el.nom} retiré du catalogue`)}
                    >
                      Retirer
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
        {liste.length === 0 && (
          <p className="empty">
            {tous.length === 0 ? "Le catalogue est vide : ajoute une skill ou un agent, ou importe-les d'une machine." : "Aucun résultat pour ce filtre."}
          </p>
        )}
      </div>
    </>
  );
}

/** Ajouter au catalogue : écrire une skill ou un agent, ou l'importer du ~/.claude d'une machine. */
function Ajout({ machines, onDone }: { machines: Machine[]; onDone: () => void }) {
  const toast = useToast();
  const [genre, setGenre] = useState<"skills" | "agents">("skills");
  const [nom, setNom] = useState("");
  const [depuis, setDepuis] = useState("");
  const [contenu, setContenu] = useState("");

  async function envoyer(e: FormEvent) {
    e.preventDefault();
    if (!NOM.test(nom)) return toast("Nom : lettres, chiffres, - et _ seulement.");
    try {
      const el = depuis ? await api.importCatalogue(genre, nom, depuis) : await api.saveCatalogue(genre, nom, contenu);
      toast(`${el.nom} ajouté au catalogue${depuis ? ` depuis ${depuis}` : ""}`);
      setNom("");
      setContenu("");
      onDone();
    } catch (err) {
      toast((err as Error).message);
    }
  }

  return (
    <form className="addm" aria-label="Ajouter au catalogue" onSubmit={(e) => void envoyer(e)}>
      <fieldset className="seg">
        <legend>Genre</legend>
        <label>
          <input type="radio" name="genre" checked={genre === "skills"} onChange={() => setGenre("skills")} /> Skill
        </label>
        <label>
          <input type="radio" name="genre" checked={genre === "agents"} onChange={() => setGenre("agents")} /> Agent
        </label>
      </fieldset>
      <label>
        Nom
        <input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="systemd" className="mono" />
      </label>
      <label>
        Source
        <select value={depuis} onChange={(e) => setDepuis(e.target.value)}>
          <option value="">Écrire ici</option>
          {machines.map((m) => (
            <option key={m.id} value={m.id}>
              Importer du ~/.claude de {m.name}
            </option>
          ))}
        </select>
      </label>
      {!depuis && (
        <label className="large">
          Contenu ({genre === "skills" ? "SKILL.md" : "fichier de l'agent"})
          <textarea
            rows={8}
            className="mono"
            value={contenu}
            onChange={(e) => setContenu(e.target.value)}
            placeholder={"---\nname: systemd\ndescription: Diagnostiquer et relancer des services\nversion: 1.0.0\n---\n"}
          />
        </label>
      )}
      <button className="btn primary" type="submit" disabled={!nom || (!depuis && !contenu.trim())}>
        {depuis ? "Importer" : "Ajouter"}
      </button>
    </form>
  );
}

/** Installer un élément sur des machines choisies, cluster par cluster, dans le ~/.claude ou un dossier de projet. */
export function Installer({ item, machines, onClose }: { item: Item; machines: Machine[]; onClose: () => void }) {
  const [choix, setChoix] = useState<Set<string>>(new Set());
  const [dossier, setDossier] = useState("");
  const [enCours, setEnCours] = useState(false);
  const [resultats, setResultats] = useState<ResultatInstallation[] | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const groupes = clusterGroups(machines);
  const basculer = (ids: string[], on: boolean) =>
    setChoix((c) => {
      const n = new Set(c);
      ids.forEach((id) => (on ? n.add(id) : n.delete(id)));
      return n;
    });

  async function lancer(e: FormEvent) {
    e.preventDefault();
    setEnCours(true);
    setErreur(null);
    try {
      setResultats(await api.installer(item.genre, item.nom, [...choix], dossier.trim() || null));
    } catch (err) {
      setErreur((err as Error).message);
    } finally {
      setEnCours(false);
    }
  }

  const nomDe = (id: string) => machines.find((m) => m.id === id)?.name ?? id;
  return (
    <form className="addm bulk install" aria-label={`Installer ${item.nom}`} onSubmit={(e) => void lancer(e)}>
      <p className="large">
        <b>
          Installer {SINGULIER[item.genre]} <span className="mono">{item.nom}</span>
        </b>
        {item.version && <span className="note"> · v{item.version}</span>}
      </p>
      <div className="large pickers">
        {groupes.map((g) => {
          const ids = g.machines.map((x) => x.machine.id);
          const tous = ids.every((id) => choix.has(id));
          return (
            <fieldset key={g.id} className="pick-g">
              <legend>
                <label>
                  <input type="checkbox" checked={tous} onChange={() => basculer(ids, !tous)} aria-label={`Tout ${g.titre}`} /> {g.titre}
                </label>
              </legend>
              {g.machines.map(({ machine: m }) => (
                <label key={m.id} className="mc">
                  <input type="checkbox" checked={choix.has(m.id)} onChange={() => basculer([m.id], !choix.has(m.id))} /> {m.name}
                </label>
              ))}
            </fieldset>
          );
        })}
      </div>
      <label>
        Dossier
        <input value={dossier} onChange={(e) => setDossier(e.target.value)} placeholder="~ (le ~/.claude du compte)" className="mono" />
      </label>
      <p className="note">
        {item.genre === "plugins"
          ? "Vide : pour le compte (claude plugin install). Un dossier : pour ce projet seulement (--scope project)."
          : "Vide : dans le ~/.claude du compte, vu par toutes les sessions. Un dossier : dans son .claude, vu seulement par les sessions qui y travaillent."}
      </p>
      {erreur && <p className="formerr">{erreur}</p>}
      {resultats && (
        <ul className="large resultats" aria-label="Résultat de l'installation">
          {resultats.map((r) => (
            <li key={r.machine_id} className={r.ok ? "mnote ok" : "mnote err"}>
              {nomDe(r.machine_id)} : {r.ok ? "installé" : r.erreur}
            </li>
          ))}
        </ul>
      )}
      <div className="acts">
        <button className="btn primary" type="submit" disabled={choix.size === 0 || enCours}>
          {enCours ? "Installation…" : `Installer sur ${choix.size} machine${choix.size > 1 ? "s" : ""}`}
        </button>
        <button className="btn ghost" type="button" onClick={onClose}>
          Fermer
        </button>
      </div>
    </form>
  );
}

type Lu = { ok: true; inv: Inventaire } | { ok: false; erreur: string };
interface Ligne {
  genre: GenreCatalogue;
  nom: string;
  /** machine → où et quelle version */
  sur: Record<string, { dossier: string; version: string | null }[]>;
}

/** Les lignes du tableau « où c'est installé », tirées des inventaires des machines. */
export function lignes(lus: Record<string, Lu>): Ligne[] {
  const par = new Map<string, Ligne>();
  const ajouter = (genre: GenreCatalogue, nom: string, machine: string, dossier: string, version: string | null) => {
    const cle = `${genre}/${nom}`;
    const l = par.get(cle) ?? { genre, nom, sur: {} };
    (l.sur[machine] ??= []).push({ dossier, version });
    par.set(cle, l);
  };
  for (const [id, lu] of Object.entries(lus)) {
    if (!lu.ok) continue;
    lu.inv.skills.forEach((s) => ajouter("skills", s.nom, id, s.dossier, s.version));
    lu.inv.agents.forEach((a) => ajouter("agents", a.nom, id, a.dossier, a.version));
    lu.inv.plugins.forEach((p) => ajouter("plugins", p.id, id, p.scope ?? "~", p.version));
  }
  return [...par.values()].sort((a, b) => a.genre.localeCompare(b.genre) || a.nom.localeCompare(b.nom));
}

// shortcut: un inventaire (SFTP + claude plugin list) par machine, tous en même temps ; à limiter au-delà de quelques dizaines.
function OuInstalle({ cat, machines }: { cat: Catalogue; machines: Machine[] }) {
  const [lus, setLus] = useState<Record<string, Lu>>({});
  const [filtre, setFiltre] = useState<GenreCatalogue | "tout">("tout");
  const [ouvert, setOuvert] = useState<string | null>(null);
  const [maj, setMaj] = useState<Item | null>(null);
  const [tour, setTour] = useState(0);
  const groupes = clusterGroups(machines);

  useEffect(() => {
    let vivant = true;
    setLus({});
    for (const m of machines)
      api.inventaire(m.id).then(
        (inv) => vivant && setLus((l) => ({ ...l, [m.id]: { ok: true, inv } })),
        (e: Error) => vivant && setLus((l) => ({ ...l, [m.id]: { ok: false, erreur: e.message } })),
      );
    return () => {
      vivant = false;
    };
    // les machines ne changent pas pendant la lecture ; « Relire » relance
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour]);

  const enLecture = machines.filter((m) => !lus[m.id]).length;
  const injoignables = machines.flatMap((m) => {
    const lu = lus[m.id];
    return lu && !lu.ok ? [{ m, erreur: lu.erreur }] : [];
  });
  const liste = lignes(lus).filter((l) => filtre === "tout" || l.genre === filtre);
  const versionCatalogue = (l: Ligne) =>
    l.genre === "plugins" ? cat.plugins.find((p) => p.id === l.nom)?.version : cat.elements.find((e) => e.genre === l.genre && e.nom === l.nom)?.version;

  return (
    <>
      <div className="bank-bar">
        <div className="row" role="group" aria-label="Genre">
          {GENRES.map(([g, label]) => (
            <button key={g} type="button" className="fchip" aria-pressed={filtre === g} onClick={() => setFiltre(g)}>
              {label}
            </button>
          ))}
        </div>
        <span className="note">{enLecture ? `Lecture de ${enLecture} machine${enLecture > 1 ? "s" : ""}…` : `${machines.length} machines lues`}</span>
        <button className="btn" type="button" onClick={() => setTour((t) => t + 1)} disabled={enLecture > 0}>
          Relire
        </button>
      </div>
      {injoignables.map(({ m, erreur }) => (
        <p key={m.id} className="mnote err">
          {m.name} : {erreur}
        </p>
      ))}
      {maj && <Installer item={maj} machines={machines} onClose={() => setMaj(null)} />}
      <div className="tbl">
        <table className="inst-tbl">
          <thead>
            <tr>
              <th>Nom</th>
              <th>Version</th>
              {groupes.map((g) => (
                <th key={g.id}>
                  {g.titre} <small className="note">{g.machines.length}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {liste.map((l) => {
              const cle = `${l.genre}/${l.nom}`;
              const versions = [...new Set(Object.values(l.sur).flat().map((x) => x.version ?? "?"))];
              const vc = versionCatalogue(l);
              const enRetard = !!vc && versions.some((v) => v !== vc);
              return [
                <tr key={cle} className={ouvert === cle ? "open" : undefined}>
                  <td>
                    <button className="exp" type="button" aria-expanded={ouvert === cle} onClick={() => setOuvert(ouvert === cle ? null : cle)}>
                      <span className="car" aria-hidden="true">
                        ▸
                      </span>
                      <b className="mono">{l.nom}</b>
                    </button>{" "}
                    <span className="kind">{SINGULIER[l.genre]}</span>
                  </td>
                  <td className="mono">
                    {versions.join(", ")}
                    {enRetard && (
                      <button
                        className="btn small upd"
                        type="button"
                        title={`Le catalogue a la version ${vc}`}
                        onClick={() => setMaj({ genre: l.genre, nom: l.nom, version: vc ?? null, description: "", source: "" })}
                      >
                        → {vc}
                      </button>
                    )}
                  </td>
                  {groupes.map((g) => {
                    const k = g.machines.filter((x) => l.sur[x.machine.id]).length;
                    return (
                      <td key={g.id} className="covc">
                        <div className="cov" aria-hidden="true">
                          <span style={{ width: `${(k / g.machines.length) * 100}%` }} />
                        </div>
                        <small className="mono">
                          {k}/{g.machines.length}
                        </small>
                      </td>
                    );
                  })}
                </tr>,
                ouvert === cle && (
                  <tr key={`${cle}-d`} className="detail-row">
                    <td colSpan={2 + groupes.length}>
                      <ul className="detail">
                        {machines.map((m) =>
                          (l.sur[m.id] ?? []).map((x) => (
                            <li key={`${m.id}${x.dossier}`}>
                              <b>{m.name}</b> <span className="mono">{x.dossier === "~" ? "~/.claude" : x.dossier}</span>
                              {x.version && <span className="note mono"> v{x.version}</span>}
                            </li>
                          )),
                        )}
                      </ul>
                    </td>
                  </tr>
                ),
              ];
            })}
            {liste.length === 0 && !enLecture && (
              <tr>
                <td colSpan={2 + groupes.length} className="empty">
                  Rien d'installé pour ce filtre.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="note">Ouvre une ligne pour voir chaque machine et son dossier. Une version plus récente au catalogue se réinstalle avec « → ».</p>
    </>
  );
}
