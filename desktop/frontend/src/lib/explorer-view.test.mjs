import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "./workspace-state") {
      return next("data:text/javascript," + encodeURIComponent(`
        const state = new Map([["explorerView", { changedOnly: true, hideHiddenFiles: true, hideDotfiles: true }]]);
        export const readState = key => state.get(key);
        export const writeState = (key, value) => state.set(key, value);
      `));
    }
    return next(["./paths", "./tree"].includes(name) ? name + ".ts" : name, context);
  },
});
const { explorerHiddenPaths, explorerSearchRows } = await import("./explorer-view.ts");
const initial = await import("./explorer-view.ts?initial");
const restored = await import("./explorer-view.ts?restored");
hooks.deregister();

test("retired hidden-file preferences are ignored on load", () => {
  assert.equal(Object.hasOwn(initial.explorerView(), "hideHiddenFiles"), false);
  assert.equal(Object.hasOwn(initial.explorerView(), "hideDotfiles"), false);
  assert.equal(initial.explorerView().changedOnly, true);
});

test("auto-reveal defaults on and remembers an opt-out across view changes and reloads", () => {
  assert.equal(initial.explorerView().autoReveal, true);
  initial.setExplorerView({ autoReveal: false });
  initial.setExplorerView({ flat: true });
  assert.equal(restored.explorerView().autoReveal, false);
  assert.equal(restored.explorerView().changedOnly, true);
  assert.equal(restored.explorerView().flat, true);
  restored.setExplorerView({ autoReveal: true, flat: false });
});

test("only attribute-hidden entries get indicators", () => {
  const marked = explorerHiddenPaths({
    a: [{ relativePath: "a/.env", hidden: false }, { relativePath: "a/private", hidden: true }],
  }, ["a/.env", "b/secret.txt"]);
  assert.deepEqual([...marked].sort(), ["a/private", "b/secret.txt"]);
});

const items = ["app", "app/index.ts", "App.ts", "apple.ts", "my-app.ts", "a-p-p.ts"].map(path => ({
  path, name: path.split("/").at(-1), kind: path === "app" ? "folder" : "file",
}));
function results(query, options, flat = true) {
  return explorerSearchRows(items, query, flat, options).map(row => row.entry.relativePath).sort();
}

test("exact keeps literal substrings and skips fuzzy matches", () => {
  assert.ok(results("app").includes("a-p-p.ts"));
  assert.deepEqual(results("app", { exact: true, kind: "file" }), ["App.ts", "apple.ts", "my-app.ts"]);
  assert.deepEqual(results("App", { caseSensitive: true }), ["App.ts"]);
  assert.deepEqual(results("app/index.", { exact: true }), ["app/index.ts"]);
});

test("whole words respect punctuation and case without including folder contents", () => {
  assert.deepEqual(results("app", { wholeWord: true }, false), ["App.ts", "app", "my-app.ts"]);
  assert.deepEqual(results("app", { wholeWord: true, caseSensitive: true, exact: true }), ["app", "my-app.ts"]);
});

test("kind filters work without text and keep only the requested kind", () => {
  for (const flat of [true, false]) {
    assert.deepEqual(results("", { kind: "folder" }, flat), ["app"]);
    assert.deepEqual(results("index", { kind: "file" }, flat), ["app/index.ts"]);
    assert.equal(results("", { kind: "file" }, flat).length, 5);
  }
});
