import { defineConfig, devices } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Les tests de bout en bout tournent contre le vrai serveur claude-remote, avec le faux Claude
// (rien n'est envoyé à Anthropic) et une base neuve à chaque lancement. L'interface doit être
// construite avant (`npm run build`).
const PORT = 8798;
const db = join(tmpdir(), `claude-remote-e2e-${Date.now()}.db`);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1, // une seule base partagée : les parcours se suivent
  retries: 0, // parcours en série sur une même base : relancer un seul test n'a pas de sens
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "off" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `uv run --project ../server claude-remote serve --fake --db ${db} --port ${PORT} --web dist`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
