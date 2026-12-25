import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The store imports the whole app, so the function is tested on its own.
const source = readFileSync(new URL("./stores/agents.ts", import.meta.url), "utf8");
const body = source.slice(source.indexOf("export function beforeTurn("), source.indexOf("export function historyItems("));
const { outputText } = ts.transpileModule(body, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } });
const { beforeTurn } = await import("data:text/javascript," + encodeURIComponent('const newId = kind => kind + "-new";\n' + outputText));

const user = (id, text) => ({ kind: "user", id, turnId: "history", text, context: [], media: [], at: 0 });
const reply = (id, text) => ({ kind: "message", id, turnId: "history", text });
const turn = { turnId: "turn-2", prompt: "Second", startedAt: 5 };

test("a joined turn drops what is about to be shown again", () => {
  const items = beforeTurn([user("a", "First"), reply("b", "Done"), user("c", "Second"), reply("d", "Half a rep")], turn);
  assert.deepEqual(items.map(item => item.id), ["a", "b", "c"]);
  assert.equal(items[2].turnId, "turn-2");
  assert.equal(items[2].at, 5);
  assert.equal(items[0].turnId, "history");
});

test("a joined turn shows its message when the history has none", () => {
  const items = beforeTurn([], turn);
  assert.equal(items.length, 1);
  assert.equal(items[0].text, "Second");
  assert.equal(items[0].turnId, "turn-2");
});
