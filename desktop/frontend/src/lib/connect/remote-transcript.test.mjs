import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { remoteTranscript } from "./remote-transcript.ts";

const hook = registerHooks({
  resolve: (name, context, next) => next(name === "./code-mode" && context.parentURL?.endsWith("/agent-transcript-rows.ts") ? name + ".ts" : name, context),
});
const { groupTranscript } = await import("../agent-transcript-rows.ts");
hook.deregister();

const prompt = { user: true, index: 5, text: "Fix this", ruleCount: 6, skillCount: 3 };
const updates = [
  { kind: "message", text: "I will check." },
  { kind: "thought" },
  { kind: "tool", toolKind: "read", status: "completed" },
];
const agent = parts => ({ user: false, index: 6, parts, text: "Flattened text for older readers" });

test("a remote reply uses the local run summary and collapses earlier updates", () => {
  const items = remoteTranscript({ before: 5, turn: null, history: [prompt, agent([...updates, { kind: "message", text: "Fixed." }])] });
  const [user, run] = groupTranscript(items);
  assert.equal(user.kind, "item");
  assert.deepEqual([user.item.ruleCount, user.item.skillCount], [6, 3]);
  assert.equal(run.kind, "run");
  assert.equal(items[run.summaryIndex].text, "Fixed.");
  assert.equal(run.detailCount, 3);
  assert.equal(items[3].rawInput, undefined);
});

test("an unfinished reply does not promote its pre-tool update to the summary", () => {
  const [_, run] = groupTranscript(remoteTranscript({ before: 5, turn: null, history: [prompt, agent(updates)] }));
  assert.equal(run.kind, "run");
  assert.equal(run.hasSummary, false);
});

test("paging does not change saved row IDs, and live replies do not collapse", () => {
  const history = { before: 6, turn: "active", history: [agent(updates)] };
  const live = { turn: "active", prompt: "More", text: "Streaming", ruleCount: 2 };
  const tail = remoteTranscript(history, live);
  const items = remoteTranscript({ ...history, before: 5, history: [prompt, ...history.history] }, live);
  assert.deepEqual(items.slice(1).map(item => item.id), tail.map(item => item.id));
  assert.deepEqual(groupTranscript(items).map(row => row.kind), ["item", "run", "item", "item"]);
  assert.equal(items.at(-2).ruleCount, 2);
  assert.equal(remoteTranscript({ ...history, turn: null }, live).some(item => item.turnId === "active"), false);
});

test("older Agents still display their original text without inferring a final summary", () => {
  const history = [{ user: true, text: "Hello" }, { user: false, text: "Still readable" }];
  const items = remoteTranscript({ before: 0, turn: null, history });
  assert.deepEqual(groupTranscript(items).map(row => row.kind), ["item", "item"]);
  assert.deepEqual(items.map(item => item.text), history.map(row => row.text));
});
