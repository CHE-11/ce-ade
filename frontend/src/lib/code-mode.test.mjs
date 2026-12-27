import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    const file = name.split("/").pop() ?? "";
    return next(name.startsWith("./") && !file.includes(".") ? name + ".ts" : name, context);
  },
});
const { codeModeCalls, codeModeLabel, codeModeToolName, lastTurnId } = await import("./code-mode.ts");
const { toolLabel } = await import("./agent-transcript-rows.ts");
hooks.deregister();

const tool = (title, extra = {}) => ({
  kind: "tool",
  id: title,
  turnId: "turn-1",
  title,
  toolKind: "other",
  status: "completed",
  locations: [],
  content: [],
  rawInput: extra.rawInput,
  rawOutput: undefined,
  ...extra,
});

test("codeModeToolName matches provider Code Mode tool titles", () => {
  assert.equal(codeModeToolName({ title: "ce-ade-codemode__codemode_execute" }), "codemode_execute");
  assert.equal(codeModeToolName({ title: "ce-ade-codemode.codemode_search" }), "codemode_search");
  assert.equal(codeModeToolName({ title: "codemode_describe" }), "codemode_describe");
  assert.equal(codeModeToolName({ title: "Tool call", rawInput: { name: "codemode_resume" } }), "codemode_resume");
  assert.equal(codeModeToolName({ title: "Read" }), null);
});

test("codeModeLabel and toolLabel name Code Mode calls", () => {
  assert.equal(
    codeModeLabel({ title: "ce-ade-codemode__codemode_execute", rawInput: { code: "async () => project.read('ARCHITECTURE.md', 1, 5)" } }),
    "Code Mode · execute · async () => project.read('ARCHITECTURE.md', 1, 5)",
  );
  assert.equal(
    toolLabel(tool("ce-ade-codemode.codemode_search", { rawInput: { query: "project.read" } })),
    "Code Mode · search · project.read",
  );
});

test("codeModeCalls counts Code Mode tools for a chat or turn", () => {
  const items = [
    tool("Read"),
    tool("ce-ade-codemode__codemode_execute"),
    tool("ce-ade-codemode.codemode_search", { turnId: "turn-2" }),
  ];
  assert.equal(codeModeCalls(items).length, 2);
  assert.equal(codeModeCalls(items, "turn-1").length, 1);
});

test("lastTurnId prefers the running turn", () => {
  assert.equal(lastTurnId({ running: { turnId: "live" }, items: [{ turnId: "old" }] }), "live");
  assert.equal(lastTurnId({ running: null, items: [{ turnId: "old" }, { turnId: "latest" }] }), "latest");
  assert.equal(lastTurnId({ running: null, items: [] }), null);
});
