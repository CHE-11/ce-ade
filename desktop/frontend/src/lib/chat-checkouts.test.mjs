import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./chat-checkouts.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const api = {};
new Function("exports", js)(api);

const at = (key, root, worktree, branch) => ({ key, checkout: { root, worktree, branch } });

test("chats in one worktree match and other worktrees differ", () => {
  const marks = api.checkoutMarks([
    at("a", "/w/one", "one", "fix"), at("b", "/w/one", "one", "fix"), at("c", "/w/two", "two", "feature"), at("d", "/repo", null, "main"),
  ]);
  assert.equal(marks.get("a").color, marks.get("b").color);
  assert.notEqual(marks.get("a").color, marks.get("c").color);
  assert.equal(marks.get("a").label, "Worktree: one\nBranch: fix");
  assert.deepEqual(marks.get("d"), { label: "Project folder\nBranch: main" });
});

test("a project that only uses its own folder has no marks", () => {
  assert.equal(api.checkoutMarks([at("a", "/repo", null, "main"), { key: "b" }]).size, 0);
});

test("up to twelve worktrees never share a color, whatever order they come in", () => {
  for (let count = 1; count <= 12; count++) for (let seed = 0; seed < 50; seed++) {
    const roots = Array.from({ length: count }, (_, i) => `/worktrees/${seed}-${i * 7}`);
    const colors = api.worktreeColors(roots);
    assert.equal(new Set(colors.values()).size, count);
    assert.deepEqual([...api.worktreeColors(roots.reverse())], [...colors]);
  }
  assert.equal(api.worktreeColors(Array.from({ length: 30 }, (_, i) => `/w/${i}`)).size, 30);
});
