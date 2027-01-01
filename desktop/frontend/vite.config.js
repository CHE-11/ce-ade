import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sampleProject = path.resolve(rootDir, "../..", "sample_project");
const host = process.env.TAURI_DEV_HOST;
export default defineConfig(({ command }) => ({
    define: {
        "import.meta.env.DEV_SAMPLE_PROJECT": JSON.stringify(command === "serve" && existsSync(sampleProject) ? sampleProject : null),
    },
    plugins: [react(), tailwindcss()],
    resolve: {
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
