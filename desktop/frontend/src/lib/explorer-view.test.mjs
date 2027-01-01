import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "./workspace-state") {
      return next("data:text/javascript," + encodeURIComponent(`
        const state = new Map([["explorerView", { changedOnly: true }]]);
        export const readState = key => state.get(key);
        export const writeState = (key, value) => state.set(key, value);
      `));
    }
    return next(["./paths", "./tree"].includes(name) ? name + ".ts" : name, context);
  },
});
const { explorerHiddenMatcher, explorerHiddenPaths, explorerSearchRows, explorerView, handleExplorerVisibilityShortcut } = await import("./explorer-view.ts");
const initial = await import("./explorer-view.ts?initial");
const restored = await import("./explorer-view.ts?restored");
hooks.deregister();

test("auto-reveal defaults on and remembers an opt-out across view changes and reloads", () => {
  assert.equal(initial.explorerView().autoReveal, true);
  initial.setExplorerView({ autoReveal: false });
  initial.setExplorerView({ flat: true });
  assert.equal(restored.explorerView().autoReveal, false);
  assert.equal(restored.explorerView().changedOnly, true);
  assert.equal(restored.explorerView().flat, true);
  restored.setExplorerView({ autoReveal: true, flat: false });
});

test("only attribute-hidden entries get indicators, and hidden parents suppress flat results", () => {
  const marked = explorerHiddenPaths({
    a: [{ relativePath: "a/.env", hidden: false }, { relativePath: "a/private", hidden: true }],
  }, ["a/.env", "b/secret.txt"]);
  assert.deepEqual([...marked].sort(), ["a/private", "b/secret.txt"]);
  const paths = ["a/.env", "a/.config/app", "a/private/report", "b/private/report", "b/secret.txt"];
  assert.deepEqual(paths.filter(explorerHiddenMatcher(marked)), ["a/private/report", "b/secret.txt"]);
});

test("Ctrl+H toggles hidden attributes once per press without changing other filters", () => {
  const paths = ["hidden", "hidden/config", ".env", "src/.cache/index.ts", "src/app.ts", "private"];
  const marked = new Set(["hidden", "src/app.ts"]);
  const visible = () => {
    const hidden = explorerHiddenMatcher(explorerView().hideHiddenFiles ? marked : null, path => path === "private");
    return paths.filter(path => !hidden?.(path));
  };
  assert.equal(explorerView().hideHiddenFiles, false);
  assert.deepEqual(visible(), paths.slice(0, -1));
  const press = (overrides = {}) => {
    let prevented = false, stopped = false;
    handleExplorerVisibilityShortcut({
      key: "h", ctrlKey: true, ...overrides,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
    });
    return [prevented, stopped];
  };
  for (const other of [{ ctrlKey: false }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { key: "c" }]) {
    assert.deepEqual(press(other), [false, false]);
  }
  assert.deepEqual(press(), [true, true]);
  assert.deepEqual(press({ repeat: true }), [true, true]);
  assert.deepEqual(visible(), [".env", "src/.cache/index.ts"]);
  assert.deepEqual(press({ key: "H" }), [true, true]);
  assert.deepEqual(visible(), paths.slice(0, -1));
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
