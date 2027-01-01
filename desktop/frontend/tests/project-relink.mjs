// Windows only. Start a new native process at each persistence boundary.
import { build } from "vite";
import { mkdtempSync, mkdirSync, copyFileSync, renameSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cwd, run, windowsHarness } from "../../../scripts/native-test-harness.mjs";
import assert from "node:assert/strict";

const bundle = await build({
  configFile: false,
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    write: false,
    lib: { entry: fileURLToPath(new URL("project-relink.jsx", import.meta.url)), name: "Relink", formats: ["iife"] },
  },
});
const exe = windowsHarness();
const root = mkdtempSync(join(cwd, "target", "uuid-relink-"));
const original = join(root, "original"), copy = join(root, "copy"), moved = join(root, "moved");
const sessions = join(root, ".acpx", "sessions");
const env = { ...process.env, USERPROFILE: root, TMP: root, TEMP: root };
mkdirSync(original);
mkdirSync(join(copy, ".ce-ade"), { recursive: true });
mkdirSync(sessions, { recursive: true });
writeFileSync(join(sessions, "one.json"), JSON.stringify({ acpx_record_id: "one", cwd: original, name: "main", messages: [{ text: "keep" }] }));
const records = readdirSync(sessions).filter(name => name.endsWith(".json"));
assert.equal(records.length, 1);
const record = join(sessions, records[0]);
const before = JSON.parse(readFileSync(record, "utf8"));

function stage(step) {
  console.log(step);
  const args = JSON.stringify({ step, original, copy, moved });
  const code = bundle[0].output.find(item => item.type === "chunk").code;
  writeFileSync(join(root, "stage.js"), `const finish = error => window.__TAURI_INTERNALS__.invoke("relink_finished", { error });
    try { ${code}\nRelink.start(${args}).then(() => finish(""), e => finish(String(e.stack || e))) }
    catch(e) { finish(String(e.stack || e)) }`);
  run(exe, ["--ignored", "--exact", "project_relink_test::native_relink"], false, env);
}
stage("add");
copyFileSync(join(original, ".ce-ade", "ade.json"), join(copy, ".ce-ade", "ade.json"));
stage("dialog");
renameSync(original, moved);
stage("move");
const session = JSON.parse(readFileSync(record, "utf8"));
assert.equal(session.cwd, moved);
assert.deepEqual(session.messages, before.messages);
assert.equal(session.acpx_record_id, before.acpx_record_id);
assert.ok(readFileSync(join(moved, ".ce-ade", "ade.json"), "utf8").includes(session.ceAdeProjectId));
stage("restore");
