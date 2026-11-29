import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { tokens } from "../contexte";
import { EFFORTS, MODELES, hhmm, nomModele, type Effort } from "../labels";
import type { Machine, Session, TacheCreate, TacheVue } from "../types";
import { Pill, useToast } from "./bits";

/* L'onglet « Tâches » d'un environnement : les tâches rangées par catégorie, chacune lancée en session neuve avec
 * le modèle choisi pour elle, et ses tokens. Les répétitives repartent toutes seules (planificateur du serveur). */

export const CATEGORIES: [string, string, string][] = [
  ["maintenant", "Maintenant", "part dès sa création"],
  ["repetitive", "Répétitives", "repart toute seule à intervalle régulier"],
  ["attente", "En attente", "prête, se lance à la main"],
];
const CONNUES = CATEGORIES.map(([c]) => c);

/** Modèle et effort conseillés : une vérification qui revient souvent n'a pas besoin d'un gros modèle. */
export function conseil(categorie: string): { model: string; effort: Effort } {
  return categorie === "repetitive" ? { model: "claude-haiku-5-5", effort: "low" } : { model: "claude-sonnet-5-5", effort: "medium" };
}

export function rythme(min: number | null): string {
  if (!min) return "";
  if (min % 1440 === 0) return min === 1440 ? "chaque jour" : `tous les ${min / 1440} jours`;
  if (min % 60 === 0) return min === 60 ? "toutes les heures" : `toutes les ${min / 60} h`;
  return `toutes les ${min} min`;
}

function quand(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? hhmm(iso) : `${d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })} ${hhmm(iso)}`;
}

const EXEMPLES: (TacheCreate & { pour: "serveur" | "noeud" })[] = [
  {
    pour: "noeud",
    titre: "Surveiller le RAID",
    consigne: "Lis /proc/mdstat et `mdadm --detail` des grappes. Signale un disque en panne, une grappe dégradée ou une reconstruction.",
    categorie: "repetitive",
    intervalle_min: 60,
    machine_id: "",
    ...conseil("repetitive"),
  },
  {
    pour: "serveur",
    titre: "Espace disque",
    consigne: "Avec df -h, signale les systèmes de fichiers à plus de 85 % et ce qui les remplit.",
    categorie: "repetitive",
    intervalle_min: 360,
    machine_id: "",
    ...conseil("repetitive"),
  },
  {
    pour: "serveur",
    titre: "Mises à jour en attente",
    consigne: "Liste les mises à jour en attente (sécurité d'abord), sans rien installer.",
    categorie: "attente",
    intervalle_min: null,
    machine_id: "",
    ...conseil("attente"),
  },
];

interface Props {
  serveur: Machine;
  membres: Machine[];
  sessions: Session[];
}

export function TachesTab({ serveur, membres, sessions }: Props) {
  const [taches, setTaches] = useState<TacheVue[] | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [nouvelle, setNouvelle] = useState<TacheCreate | null>(null);
  const relire = useCallback(() => {
    api.taches(serveur.id).then(
      (t) => {
        setTaches(t);
        setErreur(null);
      },
      (e: Error) => setErreur(e.message),
    );
  }, [serveur.id]);
  // Relu quand une exécution change d'état (fin de tour, accord demandé…) et chaque minute pour les répétitives.
  const etats = sessions
    .filter((s) => s.tache_id)
    .map((s) => `${s.id}:${s.status}`)
    .join(",");
  useEffect(() => {
    relire();
    const t = setInterval(relire, 60_000);
    return () => clearInterval(t);
  }, [relire, etats]);

  const categories = [...CONNUES, ...[...new Set((taches ?? []).map((t) => t.categorie))].filter((c) => !CONNUES.includes(c)).sort()];
  const total = (taches ?? []).reduce((n, t) => n + t.tokens, 0);
  const vide = (categorie = "attente"): TacheCreate => ({
    machine_id: serveur.id,
    titre: "",
    consigne: "",
    categorie,
    intervalle_min: categorie === "repetitive" ? 60 : null,
    ...conseil(categorie),
  });

  return (
    <>
      <section className="bloc">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2>Tâches de {serveur.name}</h2>
            <p className="note">
              Chaque exécution est une session neuve, avec le modèle choisi pour la tâche : un petit modèle suffit pour une
              vérification qui revient souvent.
            </p>
          </div>
          <div className="row">
            {taches && (
              <span className="chip" title="Tokens de toutes les exécutions des tâches de cet environnement">
                {tokens(total)} tokens
              </span>
            )}
            <button type="button" className="btn primary" onClick={() => setNouvelle(vide())}>
              Nouvelle tâche
            </button>
          </div>
        </div>
        {erreur && <p className="formerr">{erreur}</p>}
        {nouvelle && (
          <FormTache
            key={`${nouvelle.titre}:${nouvelle.categorie}`}
            serveur={serveur}
            membres={membres}
            depart={nouvelle}
            categories={categories}
            onFini={() => {
              setNouvelle(null);
              relire();
            }}
          />
        )}
        {taches?.length === 0 && !nouvelle && (
          <div className="row small">
            <span className="note">Pour commencer :</span>
            {EXEMPLES.map((e) => {
              const noeud = membres.find((m) => m.id !== serveur.id);
              const machine = e.pour === "noeud" && noeud ? noeud.id : serveur.id;
              return (
                <button key={e.titre} type="button" className="chip" onClick={() => setNouvelle({ ...e, machine_id: machine })}>
                  {e.titre}
                </button>
              );
            })}
          </div>
        )}
      </section>
      {taches === null && !erreur && <p className="note">Lecture des tâches…</p>}
      {taches &&
        categories.map((c) => {
          const liste = taches.filter((t) => t.categorie === c);
          const connue = CATEGORIES.find(([k]) => k === c);
          if (!liste.length && !connue) return null;
          return (
            <section key={c} className="bloc" aria-label={connue?.[1] ?? c}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2>
                  {connue?.[1] ?? c} <span className="note">· {liste.length}</span>
                </h2>
                <span className="note">{connue?.[2] ?? "catégorie à toi, se lance à la main"}</span>
              </div>
              {liste.length === 0 ? (
                <p className="note">
                  Aucune.{" "}
                  <button type="button" className="lien" onClick={() => setNouvelle(vide(c))}>
                    En ajouter une
                  </button>
                </p>
              ) : (
                <div className="tbl">
                  <table className="mtable">
                    <thead>
                      <tr>
                        <th>Tâche</th>
                        <th>Machine</th>
                        <th>Modèle</th>
                        <th>Quand</th>
                        <th>Dernière exécution</th>
                        <th>Tokens</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {liste.map((t) => (
                        <LigneTache key={t.id} t={t} membres={membres} categories={categories} onChange={relire} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}
    </>
  );
}

function LigneTache({ t, membres, categories, onChange }: { t: TacheVue; membres: Machine[]; categories: string[]; onChange: () => void }) {
  const toast = useToast();
  const [envoi, setEnvoi] = useState(false);
  const derniere = t.executions[0];
  const occupee = derniere && (derniere.status === "running" || derniere.status === "waiting_approval");
  const agir = async (f: () => Promise<unknown>, ok?: string) => {
    setEnvoi(true);
    try {
      await f();
      if (ok) toast(ok);
      onChange();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setEnvoi(false);
    }
  };
  return (
    <tr>
      <td style={{ whiteSpace: "normal" }}>
        <b>{t.titre}</b>
        <br />
        <small className="note" title={t.consigne}>
          {t.consigne.length > 90 ? `${t.consigne.slice(0, 90)}…` : t.consigne}
        </small>
      </td>
      <td className="mono">{membres.find((m) => m.id === t.machine_id)?.name ?? t.machine_id}</td>
      <td>
        <span className="chip modele">{nomModele(t.model)}</span>
        {t.effort && <small className="note"> · {EFFORTS[t.effort as Effort] ?? t.effort}</small>}
      </td>
      <td>
        {t.categorie === "repetitive" ? (
          <>
            {rythme(t.intervalle_min)}
            <br />
            <small className="note">{t.actif ? `prochaine : ${quand(t.prochaine)}` : "en pause"}</small>
          </>
        ) : (
          <small className="note">à la main</small>
        )}
      </td>
      <td>
        {derniere ? (
          <a href={`#/session/${derniere.session_id}`} title="Ouvrir la session de cette exécution">
            <Pill status={derniere.status} /> <small className="note">{quand(derniere.created_at)}</small>
          </a>
        ) : (
          <small className="note">jamais</small>
        )}
        {t.executions.length > 1 && (
          <details>
            <summary className="note">{t.executions.length - 1} précédente(s)</summary>
            {t.executions.slice(1).map((e) => (
              <div key={e.session_id}>
                <a href={`#/session/${e.session_id}`}>
                  <small>
                    {quand(e.created_at)} · {tokens(e.tokens)}
                  </small>
                </a>
              </div>
            ))}
          </details>
        )}
      </td>
      <td className="mono" title="Dernière exécution / toutes">
        {derniere ? tokens(derniere.tokens) : "–"} / {tokens(t.tokens)}
      </td>
      <td>
        <span className="row small">
          <button type="button" className="btn small" disabled={envoi || occupee} onClick={() => void agir(() => api.lancerTache(t.id), `« ${t.titre} » lancée`)}>
            Lancer
          </button>
          {t.categorie === "repetitive" && (
            <button type="button" className="btn small" disabled={envoi} onClick={() => void agir(() => api.modifierTache(t.id, { actif: !t.actif }))}>
              {t.actif ? "Pause" : "Reprendre"}
            </button>
          )}
          <label className="sr" htmlFor={`cat-${t.id}`}>
            Catégorie
          </label>
          <select
            id={`cat-${t.id}`}
            className="chip"
            value={t.categorie}
            disabled={envoi}
            onChange={(e) => {
              const categorie = e.target.value;
              void agir(() => api.modifierTache(t.id, categorie === "repetitive" && !t.intervalle_min ? { categorie, intervalle_min: 60 } : { categorie }));
            }}
          >
            {categories.map((c) => (
              <option key={c} value={c}>
                {CATEGORIES.find(([k]) => k === c)?.[1] ?? c}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn small"
            disabled={envoi}
            onClick={() => void agir(() => api.supprimerTache(t.id), `« ${t.titre} » supprimée (ses sessions restent dans l'arbre)`)}
          >
            Supprimer
          </button>
        </span>
      </td>
    </tr>
  );
}

function FormTache({
  serveur,
  membres,
  depart,
  categories,
  onFini,
}: {
  serveur: Machine;
  membres: Machine[];
  depart: TacheCreate;
  categories: string[];
  onFini: () => void;
}) {
  const toast = useToast();
  const [t, setT] = useState(depart);
  const [autre, setAutre] = useState(!categories.includes(depart.categorie));
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const maj = (champ: Partial<TacheCreate>) => setT((x) => ({ ...x, ...champ }));
  const choisirCategorie = (categorie: string) => {
    // Le modèle conseillé suit la catégorie, tant que la personne n'en a pas choisi un autre.
    const avant = conseil(t.categorie);
    const suivi = t.model === avant.model && t.effort === avant.effort ? conseil(categorie) : {};
    maj({ categorie, intervalle_min: categorie === "repetitive" ? (t.intervalle_min ?? 60) : null, ...suivi });
  };
  const creer = async () => {
    setEnvoi(true);
    setErreur(null);
    try {
      await api.creerTache(serveur.id, t);
      toast(t.categorie === "maintenant" || t.categorie === "repetitive" ? `« ${t.titre} » lancée` : `« ${t.titre} » ajoutée`);
      onFini();
    } catch (e) {
      setErreur((e as Error).message);
    } finally {
      setEnvoi(false);
    }
  };
  return (
    <form
      className="field"
      aria-label="Nouvelle tâche"
      onSubmit={(e) => {
        e.preventDefault();
        void creer();
      }}
    >
      <label htmlFor="t-titre">Titre</label>
      <input id="t-titre" value={t.titre} maxLength={120} onChange={(e) => maj({ titre: e.target.value })} placeholder="Surveiller le RAID" />
      <label htmlFor="t-consigne">Consigne pour Claude</label>
      <textarea id="t-consigne" rows={3} value={t.consigne} onChange={(e) => maj({ consigne: e.target.value })} />
      <label htmlFor="t-machine">Machine</label>
      <select id="t-machine" value={t.machine_id} onChange={(e) => maj({ machine_id: e.target.value })}>
        {membres.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.id === serveur.id ? " (serveur)" : ""}
          </option>
        ))}
      </select>
      <label htmlFor="t-cat">Catégorie</label>
      <span className="row">
        <select
          id="t-cat"
          value={autre ? "" : t.categorie}
          onChange={(e) => {
            setAutre(e.target.value === "");
            choisirCategorie(e.target.value || "");
          }}
        >
          {categories.map((c) => (
            <option key={c} value={c}>
              {CATEGORIES.find(([k]) => k === c)?.[1] ?? c}
            </option>
          ))}
          <option value="">Nouvelle catégorie…</option>
        </select>
        {autre && (
          <input
            aria-label="Nom de la catégorie"
            value={t.categorie}
            maxLength={40}
            placeholder="Sauvegardes"
            onChange={(e) => maj({ categorie: e.target.value })}
            style={{ width: "auto" }}
          />
        )}
      </span>
      {t.categorie === "repetitive" && (
        <>
          <label htmlFor="t-int">Toutes les (minutes)</label>
          <span className="row">
            <input
              id="t-int"
              type="number"
              min={5}
              max={10080}
              value={t.intervalle_min ?? 60}
              onChange={(e) => maj({ intervalle_min: Number(e.target.value) })}
              style={{ width: 110 }}
            />
            <small className="note">{rythme(t.intervalle_min)}</small>
          </span>
        </>
      )}
      <label htmlFor="t-modele">Modèle et effort</label>
      <span className="row">
        <select id="t-modele" value={t.model ?? ""} onChange={(e) => maj({ model: e.target.value || null })}>
          <option value="">Par défaut</option>
          {MODELES.map((m) => (
            <option key={m.id} value={m.id} title={m.aide}>
              {m.nom}
            </option>
          ))}
        </select>
        <select aria-label="Effort" value={t.effort ?? ""} onChange={(e) => maj({ effort: e.target.value || null })}>
          <option value="">Effort par défaut</option>
          {(Object.keys(EFFORTS) as Effort[]).map((k) => (
            <option key={k} value={k}>
              {EFFORTS[k]}
            </option>
          ))}
        </select>
      </span>
      <span />
      <span className="row">
        <button className="btn primary" disabled={envoi || !t.titre.trim() || !t.consigne.trim() || !t.categorie.trim()}>
          {t.categorie === "maintenant" || t.categorie === "repetitive" ? "Créer et lancer" : "Ajouter"}
        </button>
        <button type="button" className="btn" onClick={onFini}>
          Annuler
        </button>
        {erreur && <span className="formerr">{erreur}</span>}
      </span>
    </form>
  );
}
