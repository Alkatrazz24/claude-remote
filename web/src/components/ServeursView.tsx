import { useEffect, useState } from "react";
import { fetchResume, fetchServeurs, type EtatServeur, type Resume, type ServeurInfo } from "../client";

const ETAT: Record<EtatServeur, { label: string; cls: string }> = {
  connecte: { label: "connecté", cls: "s-done" },
  connexion: { label: "connexion…", cls: "s-run" },
  injoignable: { label: "injoignable", cls: "s-err" },
};

/** Écran d'accueil du mode client : chaque serveur (nœud de contact), son état, ses machines et ses sessions. */
export function ServeursView({ initial, every = 5000 }: { initial: ServeurInfo[]; every?: number }) {
  const [serveurs, setServeurs] = useState(initial);
  const [resumes, setResumes] = useState<Record<string, Resume | null>>({});

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      const list = (await fetchServeurs()) ?? [];
      if (stopped) return;
      setServeurs(list);
      const entries = await Promise.all(list.map(async (s) => [s.id, await fetchResume(s)] as const));
      if (!stopped) setResumes(Object.fromEntries(entries));
    };
    void tick();
    const timer = setInterval(() => void tick(), every);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [every]);

  return (
    <div className="app solo">
      <main>
        <div className="screen">
          <div className="head">
            <div>
              <h1>Serveurs</h1>
              <p>Chaque serveur pilote les machines de son cluster. Ouvre-en un pour y lancer des sessions.</p>
            </div>
          </div>
          <div className="pad">
            {serveurs.length === 0 && <p className="empty">Aucun serveur déclaré.</p>}
            <ul className="serveurs" aria-label="Serveurs">
              {serveurs.map((s) => {
                const e = ETAT[s.etat];
                const r = resumes[s.id];
                return (
                  <li key={s.id} className="serveur">
                    <div className="serveur-t">
                      <b>{s.id}</b>
                      <span className={`pill ${e.cls}`}>{e.label}</span>
                    </div>
                    <p className="mono note">{s.cible}</p>
                    {s.erreur && s.etat !== "connecte" && <p className="formerr">{s.erreur}</p>}
                    {r ? (
                      <p className="note">
                        {r.machines.length} machine{r.machines.length > 1 ? "s" : ""} ({r.machines.map((m) => m.name).join(", ")}) ·{" "}
                        {r.sessions} session{r.sessions > 1 ? "s" : ""}, {r.actives} active{r.actives > 1 ? "s" : ""}
                      </p>
                    ) : (
                      s.etat === "connecte" &&
                      s.auth && <p className="note">Ouvre-le une fois avec son mot de passe pour voir ses machines ici.</p>
                    )}
                    <a className={`btn small${s.etat === "connecte" ? " primary" : ""}`} href={`/s/${s.id}/`}>
                      Ouvrir {s.id}
                    </a>
                  </li>
                );
              })}
            </ul>
            <p className="note">
              Ton poste ouvre un tunnel SSH vers chaque serveur. Chaque serveur garde ses sessions, son garde-fou et
              son mot de passe.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
