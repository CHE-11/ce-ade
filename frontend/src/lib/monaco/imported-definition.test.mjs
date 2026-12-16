import assert from "node:assert/strict";
import test from "node:test";
import { importedDefinition } from "./imported-definition.ts";

async function resolve(text, files) {
  const offset = text.indexOf("|");
  const result = await importedDefinition("src/main.tsx", text.replace("|", ""), offset,
    async () => Object.keys(files), async path => files[path]);
  if (!result) return;
  const { path, span } = result;
  return [path, files[path].slice(span.start, span.start + span.length), files[path].slice(0, span.start).split("\n").length];
}

test("finds an unopened TypeScript function through a renamed JS import", async () => {
  const files = { "src/math.ts": "// first line\r\n\r\nexport function sum() {}" };
  assert.deepEqual(await resolve("import {sum as add} from './math.js'; a|dd()", files), ["src/math.ts", "sum", 3]);
});

test("uses project aliases, directory indexes and re-exports", async () => {
  const files = {
    "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
    "src/lib/index.ts": "export { save } from './data';",
    "src/lib/data.ts": "\nexport const save = () => 1;",
    "src/unrelated.ts": "export function save() {}",
  };
  assert.deepEqual(await resolve("import * as api from '@/lib'; api.sa|ve()", files), ["src/lib/data.ts", "save", 2]);
});

test("finds default exports with a different local name", async () => {
  const files = { "src/worker.js": "export default function processData() {}" };
  assert.deepEqual(await resolve("import run from './worker'; r|un()", files), ["src/worker.js", "processData", 1]);
});

test("does not redirect local or unresolved functions to unrelated exports", async () => {
  const files = { "src/other.ts": "export function run() {}" };
  assert.equal(await resolve("function run() {} r|un()", files), undefined);
  assert.equal(await resolve("import {run} from './missing'; r|un()", files), undefined);
  assert.equal(await resolve("import {run} from './other'; function f(run: Function){r|un()}", files), undefined);
});
