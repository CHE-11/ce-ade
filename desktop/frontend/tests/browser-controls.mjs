import { build } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// Bundle the production controls for the disposable WebView2 host, without a dev server.
export async function bundleControls() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const result = await build({
    root, configFile: false, logLevel: "error", plugins: [tailwindcss()],
    resolve: { alias: [
      // Keep the real BrowserTab and layout queue. Record IPC and agent actions
      // without accessing the developer's settings, sessions or workspace.
      {
        find: /^(?:@\/lib\/|\.\.\/\.\.\/lib\/|\.\/)(?:git-client|performance\/(?:ipc|resource-tracker)|tab-drag|terminal-drag|tree|stores\/(?:agents|editor))$/,
        replacement: fileURLToPath(new URL("./browser-test-services.ts", import.meta.url)),
      },
      { find: "@", replacement: fileURLToPath(new URL("../src", import.meta.url)) },
    ] },
    esbuild: { jsx: "automatic" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      lib: { entry: fileURLToPath(new URL("./browser-controls.tsx", import.meta.url)), formats: ["iife"], name: "BrowserControls" },
    },
  });
  return [result].flat()[0].output.find(item => item.type === "chunk").code;
}
