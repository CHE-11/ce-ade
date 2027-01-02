// Exercise the real transcript and its Tailwind styles in a disposable Windows WebView.
import tailwind from "@tailwindcss/vite";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { run, windowsHarness } from "../../../scripts/native-test-harness.mjs";

const local = path => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({
  root: local("../"), configFile: false, logLevel: "error", plugins: [tailwind()],
  resolve: { alias: { "@": local("../src") } },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.url": JSON.stringify(import.meta.url) },
  build: { write: false, lib: { entry: local("orchestrator-transcript.jsx"), name: "TranscriptFixture", formats: ["iife"] } },
});
const { output } = [bundle].flat()[0];
const css = output.find(item => item.fileName.endsWith(".css")).source;
const code = output.find(item => item.type === "chunk").code;
const exe = windowsHarness();
const profile = mkdtempSync(join(tmpdir(), "uuid-relink-orchestrator-"));
writeFileSync(join(profile, "stage.js"), `(() => {
  const finish = error => window.__TAURI_INTERNALS__.invoke("relink_finished", { error });
  try {
    document.head.appendChild(document.createElement("style")).textContent = ${JSON.stringify(css)};
    ${code}
    TranscriptFixture.check();
    finish("");
  } catch (e) { finish(String(e.stack || e)); }
})()`, "utf8");
run(exe, ["--ignored", "--exact", "project_relink_test::native_relink", "--nocapture"], false, {
  ...process.env, USERPROFILE: profile, HOME: profile, TMP: profile, TEMP: profile,
});
