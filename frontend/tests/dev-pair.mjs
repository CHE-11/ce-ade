// Two isolated Tauri processes, including when a developer already has Run Dev Pair open.
import { build } from "vite";
import tailwind from "@tailwindcss/vite";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cwd, run, windowsHarness } from "../../scripts/native-test-harness.mjs";
import { checkouts } from "../../scripts/dev-pair-checkouts.mjs";
import { daemonFixture } from "../../scripts/daemon-fixture.mjs";
import { options, roles, startPairServer } from "../../scripts/dev-pair-server.mjs";

if (process.platform !== "win32") throw Error("Dev Pair UI Tests requires Windows WebView2.");
const local = path => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({
  root: local("../"), configFile: false, logLevel: "error",
  plugins: [tailwind()], resolve: { dedupe: ["react", "react-dom"], alias: { "@": local("../src") } },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    write: false,
    lib: { entry: local("dev-pair.tsx"), formats: ["iife"], name: "PairFixture" },
  },
});
const { output } = [bundle].flat()[0];
const code = output.find(item => item.type === "chunk").code;
const css = output.find(item => item.fileName.endsWith(".css")).source;
const exe = windowsHarness();
run(exe, ["remote_computers::workspace::tests::"]);
run(exe, ["workspace_host::tests::"]);
run(exe, ["agents::sharing::"]);
run(exe, ["lsp_client::tests::"]);
run(exe, ["lsp::tests::"]);
run(exe, ["git::worktrees::"]);
const root = await mkdtemp(join(cwd, "target", "dev-pair-ui-"));
const folders = await checkouts(root);
const agentFile = join(folders.agent.project, "README.md");
const original = await readFile(agentFile);
const sample = "Local handoff with an unstaged change\n";
await writeFile(join(folders.controller.project, "README.md"), sample);
const keys = Object.fromEntries(roles.map(role => [role, randomBytes(32).toString("hex")]));
let links = 0;
const hub = await startPairServer({
  port: 0, webviewOrigin: "http://tauri.localhost", config: options([]), folders, keys,
  ready(event) {
    if (event === "paired") links++;
    console.log("Local pair", event);
  },
  restart: () => { throw Error("Unexpected restart"); },
});

let daemon;
async function exercise(role) {
  const profile = await mkdtemp(join(root, "dev-pair-ui-"));
  const args = JSON.stringify({ role, key: keys[role], port: hub.port, sample, daemonPort: daemon.port });
  const stage = `const finish = (error, timings) => window.__TAURI_INTERNALS__.invoke("relink_finished", { error, timings });
    try {
      document.head.appendChild(document.createElement("style")).textContent = ${JSON.stringify(css)};
      ${code}
      PairFixture.run(${args}).then(times => finish("", times), e => finish(String(e) + " " + e.stack));
    } catch (e) { finish(String(e) + " " + e.stack); }`;
  await writeFile(join(profile, "stage.js"), stage, "utf8");
  const child = spawn(exe, ["--ignored", "--exact", "project_relink_test::native_dev_pair", "--nocapture"], {
    cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 145000,
    env: { ...process.env, USERPROFILE: profile, TMP: profile, TEMP: profile },
  });
  // Avoid interleaving a timing sample with the other process's test output.
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", data => { output += data; });
  }
  const [exit] = await once(child, "close");
  console.log(role, output.trim());
  if (exit !== 0) throw Error(role + " native checks failed with exit " + exit);
}

try {
  daemon = await daemonFixture(root, exe, keys.controller);
  const results = await Promise.allSettled(roles.map(exercise));
  for (const result of results) if (result.status === "rejected") throw result.reason;
  if (links < 2) throw Error("Expected both a link and a reconnection.");
  if (!original.equals(await readFile(agentFile))) throw Error("The handoff wrote into the Agent's main checkout.");
  console.log("Both native panels passed light/dark layout, controls, reconnect, Git handoff and return.");
} finally {
  daemon?.close();
  hub.close();
}
