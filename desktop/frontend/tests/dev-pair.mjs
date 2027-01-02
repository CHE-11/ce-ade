// Two isolated Tauri processes, including when a developer already has Run Dev Pair open.
import { build } from "vite";
import tailwind from "@tailwindcss/vite";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startDaemon, startRelay } from "../../../scripts/connect-fixture.mjs";
import { checkouts } from "../../../scripts/dev-pair-checkouts.mjs";
import { daemonOf, roles } from "../../../scripts/dev-pair-connect.mjs";
import { cwd, run, windowsHarness } from "../../../scripts/native-test-harness.mjs";

if (process.platform !== "win32") throw Error("Dev Pair UI Tests requires Windows WebView2.");
const { WebSocketServer } = createRequire(new URL("../../../companion/package.json", import.meta.url))("next/dist/compiled/ws/index.js");
const local = path => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({
  root: local("../"), configFile: false, logLevel: "error",
  plugins: [tailwind()], resolve: { dedupe: ["react", "react-dom"], alias: [
    { find: /^@tauri-apps\/api\/core$/, replacement: local("dev-pair-ipc.ts") },
    { find: "@", replacement: local("../src") },
    // The page has no files of its own, so the editor's workers have to be part of the script.
    { find: /\?worker$/, replacement: "?worker&inline" },
  ] },
  // The WebView injects this bundle as a classic script. Inline asset URLs
  // (including the file icons in Projects) still need a valid module base.
  define: { "process.env.NODE_ENV": '"production"', "import.meta.url": JSON.stringify(import.meta.url) },
  build: {
    write: false,
    lib: { entry: local("dev-pair.tsx"), formats: ["iife"], name: "PairFixture" },
  },
});
const { output } = [bundle].flat()[0];
const code = output.find(item => item.type === "chunk").code;
const css = output.find(item => item.fileName.endsWith(".css")).source;
const exe = windowsHarness();
if (!process.argv.includes("--ui")) for (const tests of ["connect::", "agents::sharing::", "lsp_client::tests::", "lsp::tests::", "git::worktrees::"]) run(exe, [tests]);

const root = await mkdtemp(join(cwd, "target", "dev-pair-ui-"));
const folders = await checkouts(root);
const project = folders.agent.project;
// The disposable Agent has no global identity. Keep the review test local to this clone.
for (const [name, value] of [["user.name", "ce-ade test"], ["user.email", "pair@example.invalid"], ["commit.gpgsign", "false"]]) {
  execFileSync("git", ["-C", project, "config", "--local", name, value], { windowsHide: true });
}
const original = await readFile(join(project, "README.md"));
await writeFile(join(folders.controller.project, "local.txt"), "Only in the Controller checkout\n");
// Travels to the Agent and back. Its secret stays here.
const transfer = { upload: join(root, "payload"), download: join(root, "downloads") };
const payload = randomBytes(700_000);
await mkdir(join(transfer.upload, "deep"), { recursive: true });
await mkdir(transfer.download);
await writeFile(join(transfer.upload, "deep", "data.bin"), payload);
await writeFile(join(transfer.upload, "empty.txt"), "");
await writeFile(join(transfer.upload, ".env"), "SECRET=1");
const keys = Object.fromEntries(roles.map(role => [role, randomBytes(32).toString("hex")]));
const relay = await startRelay();
const windows = new Map(), stops = [relay.close];

// The window's own command adds these two things to what the daemon answers.
const login = { controller: false, agent: false };
async function answer(role, desktop, request) {
  if (typeof request.login === "boolean") login[role] = request.login;
  const result = await desktop.request(request);
  if (role === "agent" && result?.status === "unregistered") relay.allow(result.id);
  return result?.devices ? { ...result, login: login[role] } : result;
}

async function exercise(role, port) {
  const profile = await mkdtemp(join(root, "dev-pair-ui-"));
  const args = JSON.stringify({ role, port, key: keys[role], relay: relay.origin, project: folders[role].project, transfer: role === "controller" ? transfer : undefined });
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
  const desktops = {};
  let worktree;
  for (const role of roles) {
    const daemon = await startDaemon(join(root, role + "-profile"));
    stops.unshift(daemon.stop);
    desktops[role] = daemonOf(daemon.home);
    stops.unshift(desktops[role].close);
  }
  const bridge = new WebSocketServer({ host: "127.0.0.1", port: 0,
    verifyClient: ({ origin, req }) => origin === "http://tauri.localhost"
      && roles.some(role => req.headers["sec-websocket-protocol"] === "pair-" + keys[role]) });
  stops.unshift(() => bridge.close());
  bridge.on("connection", (socket, request) => {
    const role = roles.find(role => request.headers["sec-websocket-protocol"] === "pair-" + keys[role]);
    windows.set(role, socket);
    socket.on("message", async raw => {
      const message = JSON.parse(raw.toString());
      if (message.share) {
        if (message.share.drop) relay.drop();
        if (message.share.worked) {
          const entries = execFileSync("git", ["-C", project, "worktree", "list", "--porcelain"], { encoding: "utf8", windowsHide: true });
          // The composer and editor chats can each have a checkout. Git lists them by path, not creation time.
          worktree = entries.split("\n").filter(line => line.startsWith("worktree ")).map(line => line.slice(9))
            .find(path => basename(path) === message.share.checkout);
          if (!worktree) throw Error("Missing chat checkout: " + message.share.checkout);
          socket.send(JSON.stringify({ share: { worktree } }));
          const tasks = join(worktree, ".ce-ade");
          await mkdir(tasks, { recursive: true });
          await writeFile(join(tasks, "tasks.yml"), "Tasks:\n  Agent checkout:\n    command: git rev-parse --show-toplevel\n", "utf8");
        }
        for (const [other, window] of windows) if (other !== role) window.send(JSON.stringify(message));
        return;
      }
      const reply = await answer(role, desktops[role], message.request).then(result => ({ result }), error => ({ error: error.message }));
      if (socket.readyState === 1) socket.send(JSON.stringify({ id: message.id, ...reply }));
    });
  });
  await once(bridge, "listening");
  const results = await Promise.allSettled(roles.map(role => exercise(role, bridge.address().port)));
  const failed = results.filter(result => result.status === "rejected");
  if (failed.length) throw AggregateError(failed.map(result => result.reason), failed.map(result => result.reason.message).join(" "));
  if (!original.equals(await readFile(join(project, "README.md")))) throw Error("The Controller changed the Agent's original folder.");
  if (await readFile(join(worktree, "README.md"), "utf8") !== "Edited from the Controller\n") throw Error("The edit is missing in the chat's worktree.");
  const copy = join(transfer.download, "payload");
  if (!payload.equals(await readFile(join(copy, "deep", "data.bin"))) || (await readdir(copy)).sort().join() !== "deep,empty.txt") {
    throw Error("The transferred folder differs.");
  }
  if (!payload.equals(await readFile(join(worktree, "incoming", "payload", "deep", "data.bin")))) throw Error("The upload is missing in the chat's worktree.");
  console.log("Both native windows passed pairing, access changes, a remote chat, a file edit, diff review, staging and commit, a folder upload and download, Agent terminals and tasks, and a reconnect in light and dark.");
} finally {
  for (const stop of stops) await stop();
}
