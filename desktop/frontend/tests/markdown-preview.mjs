// Run the actual Tailwind layout and Monaco model in an isolated Windows WebView.
import tailwind from "@tailwindcss/vite";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { run, windowsHarness } from "../../../scripts/native-test-harness.mjs";

const local = path => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({
  root: local("../"), configFile: false, logLevel: "error", plugins: [tailwind()],
  resolve: { alias: [
    { find: "@", replacement: local("../src") },
    { find: /\?worker$/, replacement: "?worker&inline" },
  ] },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.url": JSON.stringify(import.meta.url) },
  build: { write: false, lib: { entry: local("markdown-preview.jsx"), formats: ["iife"], name: "MarkdownFixture" } },
});
const { output } = [bundle].flat()[0];
const code = output.find(item => item.type === "chunk").code;
const css = output.find(item => item.fileName.endsWith(".css")).source;
const exe = windowsHarness();
const profile = mkdtempSync(join(tmpdir(), "uuid-relink-markdown-"));
const project = join(profile, "work");
const image = join(profile, "map #1.svg");
const file = join(project, "API [v1].pdf");
mkdirSync(join(project, "docs"), { recursive: true });
mkdirSync(join(project, "2027.01.01_article"));
copyFileSync(local("../../src-tauri/icons/32x32.png"), join(project, "2027.01.01_article", "two_masks.png"));
writeFileSync(file, "%PDF-1.4", "utf8");
writeFileSync(image, '<svg xmlns="http://www.w3.org/2000/svg" width="37" height="20"/>', "utf8");
writeFileSync(join(profile, "stage.js"), `(async () => {
  const finish = error => window.__TAURI_INTERNALS__.invoke("relink_finished", { error });
  try {
    document.head.appendChild(document.createElement("style")).textContent = ${JSON.stringify(css)};
    ${code}
    MarkdownFixture.check();
    await MarkdownFixture.checkImages(${JSON.stringify({ project, image })});
    await MarkdownFixture.checkDrops(${JSON.stringify({ project, image, file })});
    finish("");
  } catch (e) { finish(String(e.stack || e)); }
})()`, "utf8");
run(exe, ["--ignored", "--exact", "project_relink_test::native_relink", "--nocapture"], false, {
  ...process.env, USERPROFILE: profile, HOME: profile, TMP: profile, TEMP: profile,
});
