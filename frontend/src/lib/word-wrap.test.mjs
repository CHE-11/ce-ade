import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

const hooks = registerHooks({
  resolve: (name, context, next) => next(name === "./file-globs" ? "./file-globs.ts" : name, context),
});
const { toggleFileWrap, wrapsFile } = await import("./word-wrap.ts");
hooks.deregister();

const defaults = { wordWrap: false, wrapGlobs: "", noWrapGlobs: "" };

test("filename globs ignore case and directories and fall back to the default", () => {
  const settings = { ...defaults, wrapGlobs: "  *.md\r\nlog?.txt " };
  assert.equal(wrapsFile(settings, "docs\\README.MD"), true);
  assert.equal(wrapsFile(settings, "logs/log1.txt"), true);
  assert.equal(wrapsFile(settings, "logs/log12.txt"), false);
  assert.equal(wrapsFile({ ...defaults, wordWrap: true }, "x.ts"), true);
});

test("toggle moves the final extension and overrides a catch-all across projects", () => {
  const settings = { ...defaults, wrapGlobs: "*.txt", noWrapGlobs: "*\n*.TS\n*.ts" };
  const next = { ...settings, ...toggleFileWrap(settings, "a/file.d.ts") };
  assert.deepEqual(next, { ...defaults, wrapGlobs: "*.txt\n*.ts", noWrapGlobs: "*" });
  assert.equal(wrapsFile(next, "b/other.TS"), true);
  assert.equal(wrapsFile(next, "a/other.js"), false);
  assert.deepEqual(toggleFileWrap(next, "other.ts"), { wrapGlobs: "*.txt", noWrapGlobs: "*\n*.ts" });
});

test("no-wrap wins ties and extensionless files use their name", () => {
  assert.equal(wrapsFile({ ...defaults, wrapGlobs: "*.ts", noWrapGlobs: "*.ts" }, "x.ts"), false);
  for (const name of ["Makefile", ".env"]) {
    const next = { ...defaults, ...toggleFileWrap(defaults, name) };
    assert.equal(wrapsFile(next, name), true);
    assert.equal(wrapsFile(next, "other" + name), false);
  }
});
