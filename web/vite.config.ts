/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// En développement, Vite relaie l'API et le WebSocket vers le serveur claude-remote local.
const server = process.env.CLAUDE_REMOTE_URL ?? "http://127.0.0.1:8790";

export default defineConfig({
  plugins: [react()],
  // Chemins relatifs : l'interface marche aussi sous /s/<serveur>/ quand le mode client la sert.
  base: "./",
  server: {
    proxy: {
      "/api": server,
      "/ws": { target: server.replace(/^http/, "ws"), ws: true },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
