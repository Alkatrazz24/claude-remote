import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import type { CleMachine, Cles, Machine, ResultatInstallation } from "../types";
import { useToast } from "./bits";

const NOM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Les machines jointes par SSH (pas le poste) : celles où l'on pose ou retire des clés. */
export const joignables = (machines: Machine[]) => machines.filter((m) => m.role !== "contact" && m.ssh_target);

/** « Clés SSH » : la clé de l'app, une banque de clés publiques, et les clés présentes sur chaque machine. */
export function ClesView({ machines }: { machines: Machine[] }) {
  const toast = useToast();
  const [cles, setCles] = useState<Cles | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const recharger = () => setVersion((v) => v + 1);

  useEffect(() => {
    api.cles().then(setCles, (e: Error) => setErreur(e.message));
  }, [version]);

  return (
    <div className="pad">
      <div className="head">
        <div>
          <h1>Clés SSH</h1>
          <p>
            La clé avec laquelle l'app joint tes machines, et les clés publiques que tu veux y installer (la tienne, celle
            d'un collègue…). Seules les parties publiques sont gardées.
          </p>
        </div>
      </div>
      {erreur && <p className="formerr">{erreur}</p>}
      {cles && (
        <>
          <section className="bloc" aria-label="Clé de l'app">
            <h2>Clé de l'app</h2>
            <p className="note">
              L'app s'en sert pour toutes ses connexions SSH. Elle est posée sur une machine au moment de l'ajouter, et ne se
              retire pas d'ici.
            </p>
            <div className="keybox mono">{cles.app.publique}</div>
            <div className="row">
              <span className="mono note">{cles.app.empreinte}</span>
              <button className="btn small" type="button" onClick={() => void navigator.clipboard?.writeText(cles.app.publique).then(() => toast("Clé copiée"))}>
                Copier la clé
              </button>
            </div>
          </section>
          <Banque cles={cles} machines={machines} onChanged={recharger} />
          <ParMachine machines={machines} cles={cles} />
        </>
      )}
    </div>
  );
}

function Banque({ cles, machines, onChanged }: { cles: Cles; machines: Machine[]; onChanged: () => void }) {
  const toast = useToast();
  const [nom, setNom] = useState("");
  const [publique, setPublique] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [ouverte, setOuverte] = useState<string | null>(null);

  function ajouter(e: FormEvent) {
    e.preventDefault();
    setErreur(null);
    if (!NOM.test(nom)) return setErreur("Nom : lettres, chiffres, point, tiret ou souligné (64 au plus).");
    api.saveCle(nom, publique.trim()).then(
      () => {
        setNom("");
        setPublique("");
        onChanged();
      },
      (err: Error) => setErreur(err.message),
    );
  }

  return (
    <section className="bloc" aria-label="Banque de clés">
      <h2>Banque de clés</h2>
      {cles.banque.length === 0 && <p className="note">Aucune clé pour l'instant. Ajoute une clé publique ci-dessous.</p>}
      <ul className="cles">
        {cles.banque.map((c) => (
          <li key={c.nom}>
            <div className="row">
              <b className="mono">{c.nom}</b>
              <span className="mono note">{c.publique.split(" ")[0]}</span>
              <span className="mono note">{c.empreinte}</span>
              {c.publique.split(" ").slice(2).join(" ") && <span className="note">{c.publique.split(" ").slice(2).join(" ")}</span>}
              <span style={{ flex: 1 }} />
              <button className="btn small" type="button" onClick={() => setOuverte(ouverte === c.nom ? null : c.nom)} aria-expanded={ouverte === c.nom}>
                Installer ou retirer…
              </button>
              <button
                className="btn small danger"
                type="button"
                aria-label={`Supprimer ${c.nom} de la banque`}
                onClick={() => void api.deleteCle(c.nom).then(onChanged, (e: Error) => toast(e.message))}
              >
                Supprimer
              </button>
            </div>
            {ouverte === c.nom && <Deployer nom={c.nom} machines={joignables(machines)} />}
          </li>
        ))}
      </ul>
      <form className="addm" aria-label="Ajouter une clé" onSubmit={ajouter}>
        <label>
          Nom
          <input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="ali-poste" className="mono" />
        </label>
        <label>
          Clé publique (contenu du fichier .pub)
          <textarea value={publique} onChange={(e) => setPublique(e.target.value)} rows={3} className="mono" placeholder="ssh-ed25519 AAAA… ali@poste" />
        </label>
        {erreur && <p className="formerr">{erreur}</p>}
        <div className="row">
          <button className="btn primary" type="submit" disabled={!nom || !publique.trim()}>
            Ajouter à la banque
          </button>
          <span className="note">Jamais de clé privée : l'app refuse tout ce qui n'est pas une clé publique.</span>
        </div>
      </form>
    </section>
  );
}

/** Installer ou retirer une clé de la banque sur plusieurs machines d'un coup. */
function Deployer({ nom, machines }: { nom: string; machines: Machine[] }) {
  const [choix, setChoix] = useState<Set<string>>(new Set());
  const [occupe, setOccupe] = useState(false);
  const [resultats, setResultats] = useState<ResultatInstallation[] | null>(null);

  const lancer = (action: typeof api.installerCle) => {
    setOccupe(true);
    action(nom, [...choix])
      .then(setResultats, (e: Error) => setResultats([...choix].map((id) => ({ machine_id: id, ok: false, erreur: e.message }))))
      .finally(() => setOccupe(false));
  };

  if (machines.length === 0) return <p className="note">Aucune machine jointe par SSH pour l'instant.</p>;
  return (
    <div className="deployer">
      <div className="ckl" role="group" aria-label={`Machines pour ${nom}`}>
        {machines.map((m) => (
          <label key={m.id}>
            <input
              type="checkbox"
              checked={choix.has(m.id)}
              onChange={(e) =>
                setChoix((c) => {
                  const n = new Set(c);
                  if (e.target.checked) n.add(m.id);
                  else n.delete(m.id);
                  return n;
                })
              }
            />
            {m.name}
          </label>
        ))}
      </div>
      <div className="row">
        <button className="btn primary small" type="button" disabled={occupe || choix.size === 0} onClick={() => lancer(api.installerCle)}>
          Installer sur {choix.size} machine{choix.size > 1 ? "s" : ""}
        </button>
        <button className="btn small" type="button" disabled={occupe || choix.size === 0} onClick={() => lancer(api.retirerCle)}>
          Retirer
        </button>
        {occupe && <span className="note">En cours…</span>}
      </div>
      {resultats && (
        <ul className="checks" aria-label="Résultats">
          {resultats.map((r) => (
            <li key={r.machine_id}>
              <span className="sdot" style={{ background: r.ok ? "var(--ok)" : "var(--crit)" }} />
              <b className="mono">{machines.find((m) => m.id === r.machine_id)?.name ?? r.machine_id}</b> {r.ok ? "fait" : r.erreur}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Les clés autorisées sur une machine (son ~/.ssh/authorized_keys), reconnues ou non. */
function ParMachine({ machines, cles }: { machines: Machine[]; cles: Cles }) {
  const toast = useToast();
  const liste = joignables(machines);
  const [id, setId] = useState(liste[0]?.id ?? "");
  const [lu, setLu] = useState<{ cles: CleMachine[] } | { erreur: string } | null>(null);
  const [tour, setTour] = useState(0);

  useEffect(() => {
    if (!id) return;
    let vivant = true;
    setLu(null);
    api.clesMachine(id).then(
      (c) => vivant && setLu({ cles: c }),
      (e: Error) => vivant && setLu({ erreur: e.message }),
    );
    return () => {
      vivant = false;
    };
  }, [id, tour, cles]);

  return (
    <section className="bloc" aria-label="Clés par machine">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2>Sur chaque machine</h2>
        {liste.length > 0 && (
          <div className="row">
            <select value={id} onChange={(e) => setId(e.target.value)} aria-label="Machine">
              {liste.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <button className="btn small" type="button" onClick={() => setTour((t) => t + 1)}>
              Relire
            </button>
          </div>
        )}
      </div>
      {liste.length === 0 && <p className="note">Aucune machine jointe par SSH pour l'instant.</p>}
      {id && !lu && <p className="note">Lecture de ~/.ssh/authorized_keys…</p>}
      {lu && "erreur" in lu && <p className="formerr">{lu.erreur}</p>}
      {lu && "cles" in lu && (
        <table aria-label="Clés autorisées">
          <thead>
            <tr>
              <th>Clé</th>
              <th>Type</th>
              <th>Empreinte</th>
              <th>Commentaire</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lu.cles.length === 0 && (
              <tr>
                <td colSpan={5} className="note">
                  Aucune clé autorisée.
                </td>
              </tr>
            )}
            {lu.cles.map((k, i) => (
              <tr key={`${k.empreinte}-${i}`}>
                <td>{k.nom === "app" ? <b>clé de l'app</b> : k.nom ? <b className="mono">{k.nom}</b> : <span className="note">inconnue</span>}</td>
                <td className="mono">{k.type}</td>
                <td className="mono">{k.empreinte}</td>
                <td>{k.commentaire}</td>
                <td>
                  {k.nom && k.nom !== "app" && (
                    <button className="btn small" type="button" onClick={() =>
                        void api.retirerCle(k.nom as string, [id]).then(
                          ([r]) => (r?.ok ? setTour((t) => t + 1) : toast(r?.erreur ?? "échec")),
                          (e: Error) => toast(e.message),
                        )
                      }>
                      Retirer
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="note">Une clé inconnue n'est pas dans la banque : ajoute-la à la banque pour pouvoir la retirer ou l'installer ailleurs.</p>
    </section>
  );
}
