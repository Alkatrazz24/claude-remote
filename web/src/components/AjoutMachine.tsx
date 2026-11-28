import { useEffect, useState, type FormEvent } from "react";
import { api, installerUrl } from "../api";
import { claudeState } from "../labels";
import type { Machine, MachineCheck, MachineKind } from "../types";

const ETAPES = ["La machine", "La clé SSH", "Vérification", "Installation"];
const DOSSIER = "/opt/claude-remote";

interface Props {
  machines: Machine[];
  /** Après chaque étape qui change une machine : la liste à jour. */
  onChanged: () => Promise<void>;
  onClose: () => void;
}

type Point = { ok: boolean | null; label: string; detail?: string };

/** Ce que dit la vérification, point par point. */
export function points(r: MachineCheck): Point[] {
  if (!r.ok)
    return [
      {
        ok: false,
        label: "Connexion SSH avec la clé de l'app",
        detail: r.erreur ?? "injoignable",
      },
    ];
  const claude = claudeState(r);
  return [
    { ok: true, label: "Connexion SSH avec la clé de l'app" },
    {
      ok: !!r.claude_remote,
      label: "claude-remote",
      detail: r.claude_remote ?? "à installer",
    },
    {
      ok: !!r.claude_code,
      label: "Claude Code",
      detail: r.claude_code ?? "à installer",
    },
    {
      ok: r.claude_code ? r.claude_connecte === true && claude.ok : null,
      label: "Claude Code connecté avec ton abonnement",
      detail: r.claude_code ? claude.text : "après l'installation",
    },
  ];
}

/** Ajouter un serveur ou un nœud, en quatre étapes : la machine, la clé, la vérification, l'installation. */
export function AjoutMachine({ machines, onChanged, onClose }: Props) {
  const [etape, setEtape] = useState(0);
  const [kind, setKind] = useState<MachineKind>("serveur");
  const [nom, setNom] = useState("");
  const [cible, setCible] = useState("");
  const [parent, setParent] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [cle, setCle] = useState<string | null>(null);
  const [motDePasse, setMotDePasse] = useState("");
  const [occupe, setOccupe] = useState(false);
  const [check, setCheck] = useState<MachineCheck | null>(null);
  const [conteneur, setConteneur] = useState(false);
  const [dossier, setDossier] = useState(DOSSIER);
  const [log, setLog] = useState<string | null>(null);
  const [fin, setFin] = useState<{ ok: boolean; text: string } | null>(null);
  const serveurs = machines.filter((m) => m.kind === "serveur");

  useEffect(() => {
    if (etape === 1 && cle === null)
      api.cle().then(
        (c) => setCle(c.publique),
        (e: Error) => setCle(`indisponible : ${e.message}`),
      );
  }, [etape, cle]);

  async function pas(action: () => Promise<void>) {
    setOccupe(true);
    setErreur(null);
    try {
      await action();
    } catch (e) {
      setErreur((e as Error).message);
    } finally {
      setOccupe(false);
    }
  }

  const verifier = (machineId: string) =>
    pas(async () => {
      setCheck(null);
      setCheck(await api.testMachine(machineId));
      await onChanged();
      setEtape(2);
    });

  function creer(e: FormEvent) {
    e.preventDefault();
    const m = nom.trim().toLowerCase();
    if (!m || !cible.trim())
      return setErreur("Indique un nom et l'accès SSH (utilisateur@hôte).");
    if (kind === "noeud" && !parent)
      return setErreur("Choisis le serveur de ce nœud.");
    void pas(async () => {
      await api.addMachine({
        id: m,
        name: m,
        kind,
        ssh_target: cible.trim(),
        parent_id: kind === "noeud" ? parent : null,
      });
      setId(m);
      await onChanged();
      setEtape(1);
    });
  }

  function poserCle(e: FormEvent | null, parServeur = false) {
    e?.preventDefault();
    if (!id) return;
    const pw = motDePasse;
    setMotDePasse("");
    void pas(async () => {
      if (pw || parServeur)
        await api.installKey(id, parServeur ? undefined : pw);
    }).then(() => verifier(id));
  }

  function installer() {
    if (!id) return;
    setLog("");
    setFin(null);
    setOccupe(true);
    const ws = new WebSocket(installerUrl(id, conteneur, dossier.trim()));
    ws.onmessage = (e) =>
      setLog((l) => ((l ?? "") + String(e.data)).slice(-6000));
    ws.onclose = (e) => {
      setOccupe(false);
      if (e.code !== 1000)
        return setFin({
          ok: false,
          text: e.reason || "connexion perdue pendant l'installation",
        });
      api.testMachine(id).then(
        async (r) => {
          setCheck(r);
          setFin(claudeState(r));
          await onChanged();
        },
        () => setFin({ ok: true, text: "Installé." }),
      );
    };
  }

  const pret =
    check?.ok &&
    check.claude_remote &&
    check.claude_code &&
    check.claude_connecte === true;
  const aConnecter =
    check?.ok && check.claude_code && check.claude_connecte !== true;
  return (
    <section className="wizard" aria-label="Ajouter une machine">
      <header>
        <p className="note">
          {kind === "serveur" ? "Ajouter un serveur" : "Ajouter un nœud"} ·
          étape {etape + 1} sur {ETAPES.length}
        </p>
        <h2>{ETAPES[etape]}</h2>
        <div className="steps" aria-hidden="true">
          {ETAPES.map((_, i) => (
            <i key={i} className={i <= etape ? "on" : undefined} />
          ))}
        </div>
      </header>

      {etape === 0 && (
        <form className="addm" aria-label="La machine" onSubmit={creer}>
          <fieldset className="seg">
            <legend>Type</legend>
            <label>
              <input
                type="radio"
                name="kind"
                checked={kind === "serveur"}
                onChange={() => setKind("serveur")}
              />{" "}
              Serveur
            </label>
            <label>
              <input
                type="radio"
                name="kind"
                checked={kind === "noeud"}
                onChange={() => setKind("noeud")}
              />{" "}
              Nœud
            </label>
          </fieldset>
          <label>
            Nom
            <input
              value={nom}
              onChange={(e) => setNom(e.target.value)}
              placeholder="s01"
              pattern="[a-zA-Z0-9][a-zA-Z0-9-]*"
            />
          </label>
          <label>
            Accès SSH
            <input
              value={cible}
              onChange={(e) => setCible(e.target.value)}
              placeholder="root@10.0.0.1"
              className="mono"
            />
          </label>
          {kind === "noeud" && (
            <label>
              Serveur
              <select
                value={parent}
                onChange={(e) => setParent(e.target.value)}
              >
                <option value="">Choisir…</option>
                {serveurs.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="note">
            {kind === "serveur"
              ? "Un serveur porte la configuration de son cluster et sert de passage vers ses nœuds."
              : "Un nœud se joint en passant par son serveur : son adresse est celle vue depuis le serveur."}
          </p>
          {erreur && <p className="formerr">{erreur}</p>}
          <div className="acts start">
            <button className="btn primary" type="submit" disabled={occupe}>
              Continuer
            </button>
            <button className="btn ghost" type="button" onClick={onClose}>
              Annuler
            </button>
          </div>
        </form>
      )}

      {etape === 1 && (
        <form className="addm" aria-label="La clé SSH" onSubmit={poserCle}>
          <p className="large">
            L'app se connecte avec sa propre clé. Ajoute-la à{" "}
            <span className="mono">~/.ssh/authorized_keys</span> sur {id}, ou
            donne le mot de passe une fois et l'app la pose elle-même.
            {kind === "noeud" &&
              " Si le serveur joint déjà ce nœud avec ses propres clés, l'app peut aussi la poser en passant par lui, sans mot de passe."}
          </p>
          <div className="large keybox mono" aria-label="Clé publique de l'app">
            {cle ?? "lecture…"}
          </div>
          <div className="acts start large">
            <button
              className="btn small"
              type="button"
              disabled={!cle}
              onClick={() => cle && void navigator.clipboard?.writeText(cle)}
            >
              Copier la clé
            </button>
          </div>
          <label>
            Mot de passe SSH (facultatif)
            <input
              type="password"
              autoComplete="off"
              value={motDePasse}
              onChange={(e) => setMotDePasse(e.target.value)}
              placeholder="jamais enregistré"
            />
          </label>
          {erreur && <p className="formerr">{erreur}</p>}
          <div className="acts start">
            <button className="btn primary" type="submit" disabled={occupe}>
              {motDePasse
                ? "Poser la clé et vérifier"
                : "J'ai ajouté la clé : vérifier"}
            </button>
            {kind === "noeud" && parent && (
              <button
                className="btn"
                type="button"
                disabled={occupe}
                onClick={() => poserCle(null, true)}
              >
                Sans mot de passe, par{" "}
                {machines.find((m) => m.id === parent)?.name ?? parent}
              </button>
            )}
            <button className="btn ghost" type="button" onClick={onClose}>
              Plus tard
            </button>
          </div>
        </form>
      )}

      {etape === 2 && (
        <div className="addm">
          {!check && <p className="large note">Vérification…</p>}
          {check && (
            <ul className="checks large" aria-label="Vérification">
              {points(check).map((p) => (
                <li
                  key={p.label}
                  className={
                    p.ok === true ? "ok" : p.ok === false ? "err" : undefined
                  }
                >
                  <span className="ic" aria-hidden="true">
                    {p.ok === true ? "✓" : p.ok === false ? "✕" : "…"}
                  </span>
                  {p.label}
                  {p.detail && <small>{p.detail}</small>}
                </li>
              ))}
            </ul>
          )}
          {erreur && <p className="formerr">{erreur}</p>}
          <div className="acts start large">
            {check && !check.ok && (
              <button className="btn" type="button" onClick={() => setEtape(1)}>
                Retour à la clé
              </button>
            )}
            {check?.ok && !check.claude_remote && (
              <button
                className="btn primary"
                type="button"
                onClick={() => setEtape(3)}
              >
                Installer
              </button>
            )}
            {aConnecter && check.claude_remote && (
              <a className="btn primary" href={`#/terminal/${id}/connexion`}>
                Se connecter à Claude Code
              </a>
            )}
            <button
              className="btn"
              type="button"
              disabled={occupe || !id}
              onClick={() => id && void verifier(id)}
            >
              Revérifier
            </button>
            <button
              className={pret ? "btn primary" : "btn ghost"}
              type="button"
              onClick={onClose}
            >
              {pret ? "Terminer" : "Fermer"}
            </button>
          </div>
        </div>
      )}

      {etape === 3 && (
        <div className="addm">
          <fieldset className="seg">
            <legend>Installer claude-remote</legend>
            <label>
              <input
                type="radio"
                name="ou"
                checked={!conteneur}
                onChange={() => setConteneur(false)}
              />{" "}
              Sur l'hôte
            </label>
            <label>
              <input
                type="radio"
                name="ou"
                checked={conteneur}
                onChange={() => setConteneur(true)}
              />{" "}
              En conteneur
            </label>
          </fieldset>
          <label>
            Dossier d'installation
            <input
              value={conteneur ? "dans l'image" : dossier}
              disabled={conteneur}
              onChange={(e) => setDossier(e.target.value)}
              className="mono"
            />
          </label>
          <p className="note">
            {conteneur
              ? "Podman (ou Docker) : rien d'autre ne change sur la machine, et Claude n'y voit que le conteneur et le réseau de l'hôte."
              : "Sur l'hôte : accès direct aux outils de la machine."}{" "}
            Sans interaction : root, ou sudo sans mot de passe (sinon, bouton «
            Installer » de la machine, dans le terminal).
          </p>
          {log !== null && (
            <pre className="log large" aria-label="Installation">
              {log || "connexion…"}
            </pre>
          )}
          {fin && (
            <p
              className={fin.ok ? "mnote ok large" : "mnote err large"}
              role="status"
            >
              {fin.text}
            </p>
          )}
          <div className="acts start large">
            {!fin && (
              <button
                className="btn primary"
                type="button"
                disabled={occupe}
                onClick={installer}
              >
                {occupe ? "Installation…" : "Installer"}
              </button>
            )}
            {fin && check && aConnecter && (
              <a className="btn primary" href={`#/terminal/${id}/connexion`}>
                Se connecter à Claude Code
              </a>
            )}
            {fin && !fin.ok && (
              <button className="btn" type="button" onClick={installer}>
                Réessayer
              </button>
            )}
            <button
              className="btn ghost"
              type="button"
              onClick={onClose}
              disabled={occupe}
            >
              {fin ? "Terminer" : "Plus tard"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
