import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "../../node_modules/typescript/lib/typescript.js";
import { create } from "zustand";

async function store(spaces) {
  const source = await readFile(new URL("../components/Panels/SpacesPanel/spacesStore.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const imports = { zustand: { create }, "zustand/middleware": { persist: init => init }, "../../../lib/git-client": { spaces } };
  vm.runInNewContext(outputText, { exports, require: name => imports[name] });
  return exports;
}

test("object URLs keep path separators and escape reserved characters", async () => {
  const { objectUrl } = await store({});
  const base = "https://cdn.example.org/assets/";
  assert.equal(objectUrl(base, "a b/#?%+é"), base + "a%20b/%23%3F%25%2B%C3%A9");
  assert.throws(() => objectUrl(base, "folder/../private"));
});

test("late pages cannot replace a different bucket, and load more uses the cursor", async () => {
  let finish;
  const { browse, useSpaces } = await store({
    list: (id, prefix, token) => id === "first" ? new Promise(resolve => { finish = resolve; })
      : { folders: [], objects: [{ key: token ?? "one" }], nextContinuationToken: "two" },
  });
  const pending = browse("first");
  await browse("second");
  await browse("second", "", true);
  finish({ objects: [] });
  await pending;
  assert.equal(useSpaces.getState().selected, "second");
  assert.equal(useSpaces.getState().page.objects.map(item => item.key).join(), "one,two");
});

test("uploads stay scoped, reject stale drops and continue after a conflict", async () => {
  const calls = [];
  const { browse, useSpaces, upload } = await store({
    list: async () => ({ folders: [], objects: [] }),
    upload: async (id, prefix, path) => {
      calls.push([id, prefix, path]);
      if (path === "a") throw new Error("Already exists");
    },
  });
  await browse("second", "images/");
  await upload("first", "images/", ["wrong"]);
  await upload("second", "images/", ["a", "b"]);
  assert.deepEqual(calls, [["second", "images/", "a"], ["second", "images/", "b"]]);
  assert.match(useSpaces.getState().failures[0], /Already exists/);
  assert.equal(useSpaces.getState().progress, "");
});
