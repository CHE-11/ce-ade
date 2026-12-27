import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, defineConfig, type Plugin } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sampleProject = path.resolve(rootDir, "..", "sample_project");
const host = process.env.TAURI_DEV_HOST;

// An opaque-origin iframe cannot import modules from the app. Inline a standalone
// React runtime so vault components work offline in both dev and packaged builds.
function componentRuntime(): Plugin {
  const entry = path.join(rootDir, "src/components/KnowledgeMode/component-runtime.ts");
  return {
    name: "knowledge-component-runtime",
    resolveId(id) {
      if (id === "virtual:knowledge-runtime") return "\0" + id;
    },
    async load(id) {
      if (id !== "\0virtual:knowledge-runtime") return;
      this.addWatchFile(entry);
      const result = await build({
        configFile: false, root: rootDir, publicDir: false, logLevel: "error",
        define: { "process.env.NODE_ENV": JSON.stringify("production") },
        build: { write: false, lib: { entry, formats: ["iife"], name: "KnowledgeRuntime" } },
      });
      const bundle = Array.isArray(result) ? result[0] : result;
      if (!("output" in bundle)) throw new Error("Could not bundle the Knowledge component runtime");
      return "export default " + JSON.stringify(bundle.output[0].code);
    },
  };
}

export default defineConfig(({ command }) => ({
  define: {
    "import.meta.env.DEV_SAMPLE_PROJECT": JSON.stringify(command === "serve" && existsSync(sampleProject) ? sampleProject : null),
  },
  plugins: [react(), tailwindcss(), componentRuntime()],
  resolve: {
    dedupe: ["react", "react-dom"],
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
