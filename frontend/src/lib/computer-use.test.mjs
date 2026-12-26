import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "../../node_modules/typescript/lib/typescript.js";

async function load() {
  const source = await readFile(new URL("./computer-use.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript,${encodeURIComponent(outputText)}`);
}

test("computer use is in action only for the running turn's desktop tools", async () => {
  const { computerUseInAction } = await load();
  const running = { turnId: "turn-1" };
  assert.equal(computerUseInAction(null), false);
  assert.equal(computerUseInAction({ running: null, items: [] }), false);
  assert.equal(computerUseInAction({
    running,
    items: [{ kind: "tool", turnId: "turn-1", title: "Read file", rawInput: { path: "a.ts" } }],
  }), false);
  assert.equal(computerUseInAction({
    running,
    items: [{ kind: "tool", turnId: "turn-0", title: "screenshot_screen" }],
  }), false);
  assert.equal(computerUseInAction({
    running,
    items: [{ kind: "tool", turnId: "turn-1", title: "ce-ade-computer: launch_program", rawInput: { program: "ce-ade" } }],
  }), true);
  assert.equal(computerUseInAction({
    running,
    items: [{ kind: "tool", turnId: "turn-1", title: "Click", rawInput: { name: "mouse_click", x: 10, y: 20 } }],
  }), true);
  assert.equal(computerUseInAction({
    running,
    items: [{ kind: "tool", turnId: "turn-1", title: "mcp__ce-ade-computer__screenshot_screen" }],
  }), true);
});
