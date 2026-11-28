import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../api";
import type { Catalogue, GenreCatalogue, Inventaire, Machine, ResultatInstallation, Session } from "../types";
import { AgentsTab } from "./AgentsTab";
import { machineColor } from "../labels";
import { useToast } from "./bits";
import { clusterGroups } from "./MachinesView";

export type CatalogueTab = "banque" | "installe" | "agents";
const TABS: [CatalogueTab, string][] = [
  ["installe", "Installé"],
  ["banque", "Catalogue"],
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
  const inv = useInventaires(machines, tab !== "agents");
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
            Ce qui est installé sur tes machines, et le catalogue de ce qui peut l'être. Installe sur plusieurs machines d'un coup ; pour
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
      {cat && tab === "banque" && <Banque cat={cat} machines={machines} installes={inv.lignes} onChanged={recharger} />}
      {cat && tab === "installe" && <OuInstalle cat={cat} machines={machines} inv={inv} />}
      {tab === "agents" && <AgentsTab machines={machines} onCreated={onCreated} />}
    </div>
  );
}

const cleDe = (i: { genre: GenreCatalogue; nom: string }) => `${i.genre}/${i.nom}`;

function Banque({ cat, machines, installes, onChanged }: { cat: Catalogue; machines: Machine[]; installes: Ligne[]; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [filtre, setFiltre] = useState<GenreCatalogue | "tout">("tout");
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<Item | null>(null);
  const [ajout, setAjout] = useState(false);
  const [edite, setEdite] = useState<{ genre: "skills" | "agents"; nom: string; contenu: string } | null>(null);
  const [voirMarches, setVoirMarches] = useState(false);

  const tous = useMemo(() => items(cat), [cat]);
  const surCombien = useMemo(() => new Map(installes.map((l) => [cleDe(l), Object.keys(l.sur).length])), [installes]);
  const trouves = tous.filter(
    (i) => (filtre === "tout" || i.genre === filtre) && (!q || `${i.nom} ${i.description}`.toLowerCase().includes(q.toLowerCase())),
  );
  // Les plugins des marchés se comptent par dizaines : repliés tant qu'on ne les cherche pas.
  const deApp = trouves.filter((i) => i.genre !== "plugins");
  const marches = trouves.filter((i) => i.genre === "plugins").sort((a, b) => (surCombien.get(cleDe(b)) ?? 0) - (surCombien.get(cleDe(a)) ?? 0));
  const marchesOuverts = voirMarches || !!q || filtre === "plugins";

  function ligneCatalogue(i: Item) {
    const el = i.genre !== "plugins" ? cat.elements.find((e) => e.genre === i.genre && e.nom === i.nom) : undefined;
    const sur = surCombien.get(cleDe(i)) ?? 0;
    const [nom, marche] = i.genre === "plugins" ? i.nom.split("@") : [i.nom, undefined];
    return (
      <article className="crow" key={cleDe(i)} aria-label={`${SINGULIER[i.genre]} ${i.nom}`}>
        <span className={`bico ${i.genre}`} aria-hidden="true">
          {i.genre === "skills" ? "S" : i.genre === "agents" ? "A" : "P"}
        </span>
        <div className="cmain">
          <div className="row small">
            <b className="mono">{nom}</b>
            {marche && <span className="note mono">@{marche}</span>}
            <span className="kind">{SINGULIER[i.genre]}</span>
            {i.version && <span className="note mono">v{i.version}</span>}
            {sur > 0 && <span className="badge">installé · {sur} machine{sur > 1 ? "s" : ""}</span>}
            {i.source === SOURCE_SELECTION && <span className="badge sel">sélection</span>}
          </div>
          <p className="cdesc" title={i.description}>
            {i.description || <span className="note">Sans description.</span>}
          </p>
        </div>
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
  }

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
      {deApp.length > 0 && (
        <section aria-label="Catalogue de l'app">
          <h3 className="sec-h">
            Skills et agents de l'app <small className="note">{deApp.length}</small>
          </h3>
          <div className="clist">{deApp.map((i) => ligneCatalogue(i))}</div>
        </section>
      )}
      {marches.length > 0 && (
        <section aria-label="Plugins des marchés">
          <h3 className="sec-h">
            Plugins des marchés <small className="note">{marches.length}</small>
            {!q && filtre !== "plugins" && (
              <button className="btn small ghost" type="button" aria-expanded={marchesOuverts} onClick={() => setVoirMarches((v) => !v)}>
                {marchesOuverts ? "Replier" : `Afficher les ${marches.length}`}
              </button>
            )}
          </h3>
          {marchesOuverts && <div className="clist">{marches.map((i) => ligneCatalogue(i))}</div>}
        </section>
      )}
      {trouves.length === 0 && (
        <p className="empty">
          {tous.length === 0 ? "Le catalogue est vide : ajoute une skill ou un agent, ou importe-les d'une machine." : "Aucun résultat pour ce filtre."}
        </p>
      )}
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

interface Inventaires {
  lus: Record<string, Lu>;
  lignes: Ligne[];
  enLecture: number;
  relire: () => void;
}

// shortcut: un inventaire (SFTP + claude plugin list) par machine, tous en même temps ; à limiter au-delà de quelques dizaines.
function useInventaires(machines: Machine[], actif: boolean): Inventaires {
  const [lus, setLus] = useState<Record<string, Lu>>({});
  const [tour, setTour] = useState(0);
  useEffect(() => {
    if (!actif) return;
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
  }, [tour, actif]);
  const l = useMemo(() => lignes(lus), [lus]);
  return { lus, lignes: l, enLecture: actif ? machines.filter((m) => !lus[m.id]).length : 0, relire: () => setTour((t) => t + 1) };
}

export const SOURCE_SELECTION = "claude-remote";

/** La sélection de skills fournie avec claude-remote : l'installer d'un clic là où elle manque. */
function Selection({ cat, machines, inv }: { cat: Catalogue; machines: Machine[]; inv: Inventaires }) {
  const toast = useToast();
  const [enCours, setEnCours] = useState(false);
  const selection = cat.elements.filter((e) => e.source === SOURCE_SELECTION);
  const lues = machines.filter((m) => inv.lus[m.id]?.ok);
  const manque = selection
    .map((e) => ({ e, ids: lues.filter((m) => !inv.lignes.find((l) => l.genre === e.genre && l.nom === e.nom)?.sur[m.id]).map((m) => m.id) }))
    .filter((x) => x.ids.length > 0);
  if (manque.length === 0) return null;

  async function installer() {
    setEnCours(true);
    let echecs = 0;
    for (const { e, ids } of manque) {
      try {
        echecs += (await api.installer(e.genre, e.nom, ids, null)).filter((r) => !r.ok).length;
      } catch {
        echecs += ids.length;
      }
    }
    setEnCours(false);
    toast(echecs ? `Sélection installée, ${echecs} échec${echecs > 1 ? "s" : ""} : voir Relire` : "Sélection claude-remote installée");
    inv.relire();
  }

  return (
    <section className="bloc selection" aria-label="Sélection claude-remote">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <b>Sélection claude-remote</b>
          <p className="note">
            Des skills d'administration prêtes à servir dans les sessions : {selection.map((e) => e.nom).join(", ")}. {manque.length} manque
            {manque.length > 1 ? "nt" : ""} sur au moins une machine.
          </p>
        </div>
        <button className="btn primary" type="button" disabled={enCours} onClick={() => void installer()}>
          {enCours ? "Installation…" : "Installer là où elle manque"}
        </button>
      </div>
    </section>
  );
}

const ORDRE: [GenreCatalogue, string][] = [
  ["plugins", "Plugins"],
  ["skills", "Skills"],
  ["agents", "Agents"],
];

/** Tout ce qui est installé, au même endroit : une ligne par élément, et les machines qui l'ont. */
function OuInstalle({ cat, machines, inv }: { cat: Catalogue; machines: Machine[]; inv: Inventaires }) {
  const [filtre, setFiltre] = useState<GenreCatalogue | "tout">("tout");
  const [maj, setMaj] = useState<Item | null>(null);
  const { lus, enLecture, relire } = inv;

  const injoignables = machines.flatMap((m) => {
    const lu = lus[m.id];
    return lu && !lu.ok ? [{ m, erreur: lu.erreur }] : [];
  });
  const versionCatalogue = (l: Ligne) =>
    l.genre === "plugins" ? cat.plugins.find((p) => p.id === l.nom)?.version : cat.elements.find((e) => e.genre === l.genre && e.nom === l.nom)?.version;
  const enRetard = (l: Ligne) => {
    const vc = versionCatalogue(l);
    return !!vc && Object.values(l.sur).flat().some((x) => (x.version ?? "?") !== vc);
  };
  const aMettreAJour = inv.lignes.filter(enRetard).length;

  return (
    <>
      <div className="bank-bar">
        <div className="row" role="group" aria-label="Genre">
          {GENRES.map(([g, label]) => (
            <button key={g} type="button" className="fchip" aria-pressed={filtre === g} onClick={() => setFiltre(g)}>
              {label} <small>{g === "tout" ? inv.lignes.length : inv.lignes.filter((l) => l.genre === g).length}</small>
            </button>
          ))}
        </div>
        <span className="note">
          {enLecture ? `Lecture de ${enLecture} machine${enLecture > 1 ? "s" : ""}…` : `${machines.length} machines lues`}
          {aMettreAJour > 0 && ` · ${aMettreAJour} à mettre à jour`}
        </span>
        <button className="btn" type="button" onClick={relire} disabled={enLecture > 0}>
          Relire
        </button>
      </div>
      {injoignables.map(({ m, erreur }) => (
        <p key={m.id} className="mnote err">
          {m.name} : {erreur}
        </p>
      ))}
      {maj && <Installer item={maj} machines={machines} onClose={() => setMaj(null)} />}
      {!enLecture && <Selection cat={cat} machines={machines} inv={inv} />}
      {ORDRE.filter(([g]) => filtre === "tout" || filtre === g).map(([g, titre]) => {
        const liste = inv.lignes.filter((l) => l.genre === g);
        if (liste.length === 0) return null;
        return (
          <section key={g} className="iliste" aria-label={`${titre} installés`}>
            <h3 className="sec-h">
              {titre} <small className="note">{liste.length}</small>
            </h3>
            <ul>
              {liste.map((l) => {
                const versions = [...new Set(Object.values(l.sur).flat().map((x) => x.version ?? "?"))];
                const vc = versionCatalogue(l);
                const [nom, marche] = l.genre === "plugins" ? l.nom.split("@") : [l.nom, undefined];
                return (
                  <li key={cleDe(l)} className="irow">
                    <span className={`bico ${l.genre}`} aria-hidden="true">
                      {l.genre === "skills" ? "S" : l.genre === "agents" ? "A" : "P"}
                    </span>
                    <span className="inom">
                      <b className="mono">{nom}</b>
                      {marche && <small className="note mono"> @{marche}</small>}
                    </span>
                    <span className="mono iver">
                      {versions.map((v) => (v === "?" ? "—" : `v${v}`)).join(", ")}
                      {enRetard(l) && (
                        <button
                          className="btn small upd"
                          type="button"
                          title={`Le catalogue a la version ${vc}`}
                          onClick={() => setMaj({ genre: l.genre, nom: l.nom, version: vc ?? null, description: "", source: "" })}
                        >
                          → {vc}
                        </button>
                      )}
                    </span>
                    <span className="mchips" aria-label={`Machines qui ont ${l.nom}`}>
                      {machines.flatMap((m) =>
                        (l.sur[m.id] ?? []).map((x) => (
                          <span key={`${m.id}${x.dossier}`} className="mchip" title={x.dossier === "~" ? "~/.claude" : x.dossier}>
                            <span className="mdot" style={{ background: machineColor(machines, m.id) }} />
                            {m.name}
                            {x.dossier !== "~" && x.dossier !== "user" && <small className="mono"> {x.dossier}</small>}
                          </span>
                        )),
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {inv.lignes.length === 0 && !enLecture && <p className="empty">Rien d'installé pour l'instant : choisis dans le catalogue.</p>}
    </>
  );
}
