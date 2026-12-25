import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import ts from "../../../node_modules/typescript/lib/typescript.js";
import { diffLines } from "../line-diff.ts";

test("large rewrites retain both complete files and matching interior lines", () => {
  const side = prefix => Array.from({length:1300}, (_,i) => i % 100 === 0 ? "same" + i : prefix + i);
  const a = side("left"), b = side("right");
  const rows = diffLines(a.join("\n"), b.join("\n"), false);
  assert.deepEqual(rows.flatMap(row => row.remote === null ? [] : [row.remote]), a);
  assert.deepEqual(rows.flatMap(row => row.stash === null ? [] : [row.stash]), b);
  assert.equal(rows.filter(row => row.kind === "same").length, 13);
  assert.ok(rows.every(row => !row.remoteSpans && !row.stashSpans));
});

test("worker returns gutter markers, capped card summaries and highlighted stash rows", async t => {
  async function compile(file) {
    const code = await readFile(new URL(file, import.meta.url), "utf8");
    return ts.transpileModule(code, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  }
  const worker = new Worker(`
    const { parentPort } = require("node:worker_threads");
    const self = {postMessage: value => parentPort.postMessage(value)};
    const lines = {}, kernel = {};
    ((exports) => { ${await compile("../line-diff.ts")} })(lines);
    ((exports,require) => { ${await compile("../diff-kernel.ts")} })(kernel, () => lines);
    ((exports,require) => { ${await compile("../../workers/diff.worker.ts")} })({}, key => key.endsWith("diff-kernel") ? kernel : lines);
    parentPort.on("message", data => self.onmessage({data}));
  `, {eval:true});
  t.after(() => worker.terminate());
  async function send(kind,left,right) {
    worker.postMessage({kind,left,right});
    return (await once(worker,"message"))[0];
  }
  const left = "a\r\nold word\r\nz", right = "a\r\nnew word\r\nz";
  assert.deepEqual(await send("gutter",left,right), [{line:2,kind:"modified"}]);
  assert.deepEqual(await send("stash",left,right),diffLines(left,right));
  assert.deepEqual(await send("review",left,right),diffLines(left,right));
  assert.deepEqual(await send("stats",left,right),{additions:1,deletions:1});
  const preview = await send("card","","line\n".repeat(2000));
  assert.equal(preview.added,2000);
  assert.equal(preview.lines.length,120);
  assert.equal(preview.hidden,1880);
});
