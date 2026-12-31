import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sampleProject = path.resolve(rootDir, "..", "sample_project");
const host = process.env.TAURI_DEV_HOST;

// Workspace panels are shared with Companion, outside Vite's frontend root.
// Watch the directories too, so adding a sibling module invalidates resolution.
const sharedWorkspaces: Plugin = {
  name: "ce-ade-shared-workspaces",
  configureServer(server) {
    server.watcher.add(path.resolve(rootDir, "..", "companion", "src"));
  },
};

// Both native dev tasks own this server. A reused window shares its timer.
const cacheMaintenance: Plugin = {
  name: "ce-ade-cache-maintenance",
  configureServer(server) {
    if (process.env.CE_ADE_AUTO_CLEAN !== "1" || !server.httpServer) return;
    const args = ["run", "--quiet", "--locked", "--offline", "--manifest-path", "scripts/cache-maintenance/Cargo.toml", "--", "auto"];
    let closed = false;
    function check() {
      execFile("cargo", args, { cwd: path.dirname(rootDir), windowsHide: true }, (error, output) => {
        if (error) server.config.logger.warn(`Cache maintenance failed: ${error.message}`);
        else if (output.trim()) server.config.logger.info(`Cache maintenance: ${output.trim()}`);
        // The helper remembers successful daily sweeps across dev restarts.
        if (!closed) timer = setTimeout(check, 60 * 60_000);
      });
    }
    let timer = setTimeout(check, 60_000);
    server.httpServer.once("close", () => {
      closed = true;
      clearTimeout(timer);
    });
  },
};

export default defineConfig(({ command }) => ({
  define: {
    "import.meta.env.DEV_SAMPLE_PROJECT": JSON.stringify(command === "serve" && existsSync(sampleProject) ? sampleProject : null),
  },
  plugins: [react(), tailwindcss(), sharedWorkspaces, cacheMaintenance],
  resolve: {
    dedupe: ["react", "react-dom", "lucide-react"],
    alias: {
      "@": path.resolve(rootDir, "src"),
    },
  },
  clearScreen: false,
  server: {
    port: 1421,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
