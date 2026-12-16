import assert from "node:assert/strict";
import test from "node:test";
import { explorerDestination } from "./explorer-conflict.ts";

test("only a conflict prompts, and only Replace permits overwriting", async () => {
  const stat = async name => ({ exists: name === "a.txt", folder: false });
  assert.deepEqual(await explorerDestination("b.txt", stat, assert.fail), { name: "b.txt", replace: false });
  assert.equal(await explorerDestination("a.txt", stat, async () => "skip"), null);
  assert.deepEqual(await explorerDestination("a.txt", stat, async () => "replace"), { name: "a.txt", replace: true });
});

test("copies keep extensions, dotfiles and occupied copy names", async () => {
  const names = new Set(["a.b.txt", "a.b - Copy.txt", ".env", "readme"]);
  const stat = async name => ({ exists: names.has(name), folder: false });
  const copy = name => explorerDestination(name, stat, async () => "copy");
  assert.deepEqual(await copy("a.b.txt"), { name: "a.b - Copy (2).txt", replace: false });
  assert.equal((await copy(".env")).name, ".env - Copy");
  assert.equal((await copy("readme")).name, "readme - Copy");
});
