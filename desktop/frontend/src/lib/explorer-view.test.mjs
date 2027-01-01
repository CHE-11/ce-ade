import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "./workspace-state") {
      return next("data:text/javascript,export const readState = () => {}, writeState = () => {}");
    }
    return next(["./paths", "./tree"].includes(name) ? name + ".ts" : name, context);
  },
});
const { explorerHiddenMatcher, explorerSearchRows, explorerView, handleExplorerVisibilityShortcut, isExplorerDotPath } = await import("./explorer-view.ts");
hooks.deregister();

test("hidden row indicators match the paths removed by the visibility toggle", () => {
  const paths = [".env", ".config/app", "src\\.cache\\index.ts", "app.test.ts", "private", ""];
  const marked = paths.filter(isExplorerDotPath);
  assert.deepEqual(marked, paths.slice(0, 3));
  assert.deepEqual(paths.filter(explorerHiddenMatcher(true)), marked);
  assert.deepEqual(paths.filter(explorerHiddenMatcher(true, path => path === "private")), [...marked, "private"]);
});

test("Ctrl+H toggles dotfiles once per press without changing other filters", () => {
  const paths = [".git", ".git/config", ".env", "src/.cache/index.ts", "src/app.ts", "private"];
  const visible = () => {
    const hidden = explorerHiddenMatcher(explorerView().hideDotfiles, path => path === "private");
    return paths.filter(path => !hidden?.(path));
  };
  assert.equal(explorerView().hideDotfiles, false);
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
  assert.deepEqual(visible(), ["src/app.ts"]);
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
