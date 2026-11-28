import { useState } from "react";
import { api, setToken } from "../api";

export function Login({ onDone, failed }: { onDone: () => void; failed: boolean }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState(failed ? "Mot de passe incorrect." : "");
  async function submit() {
    setToken(value);
    try {
      await api.machines();
      onDone();
    } catch {
      setToken(null);
      setError("Mot de passe incorrect.");
    }
  }
  return (
    <form
      className="login"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="brand">
        <i>&gt;</i>claude-remote
      </div>
      <label htmlFor="pw">Mot de passe de l'interface</label>
      <input id="pw" type="password" autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      {error && <p className="formerr">{error}</p>}
      <button className="btn primary" type="submit" disabled={!value}>
        Entrer
      </button>
      <p className="note">C'est le mot de passe local du serveur (CLAUDE_REMOTE_TOKEN), pas celui de ton compte Claude.</p>
    </form>
  );
}
