import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

test("dismiss targets only the matching project, split pane, session and generation", async () => {
  const source = await readFile(new URL("./task-dismiss.ts", import.meta.url), "utf8");
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports });
  const request = { project: "a", name: "Build", runId: 7, terminalId: 42 };
  const tab = { key: "target", project: "a", task: "Build", taskRunId: 7, id: 42, group: "split" };
  const siblings = [
    { ...tab, key: "other", project: "b" },
    { ...tab, key: "copy", task: "Build #2" },
    { ...tab, key: "replacement", taskRunId: 8 },
  ];
  let terminals = [tab, ...siblings];
  const get = () => ({ terminals, remove(key) { terminals = terminals.filter(item => item.key !== key); } });
  assert.equal(exports.dismissTaskTerminal(get, { ...request, terminalId: 99 }), false);
  assert.equal(terminals.length, 4);
  assert.equal(exports.dismissTaskTerminal(get, request), true);
  assert.equal(exports.dismissTaskTerminal(get, request), true);
  assert.deepEqual(terminals, siblings);
});
