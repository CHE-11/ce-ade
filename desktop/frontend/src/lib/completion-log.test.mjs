import assert from "node:assert/strict";
import { test } from "node:test";
import { completionSummary, updateCompletion, clearCompletionLog, completionFailure, finishCompletion, logCompletion, useCompletionLog } from "./completion-log.ts";
import { completionQueue } from "./inline-completion.ts";

test("out-of-order replies retain the original prompt, raw response and editor insertion", () => {
  const start = root => logCompletion(root, "request", "info", {
    instructions: "Complete", prompt: JSON.stringify({ before: root, after: ")" }), maxOutputTokens: 256,
  });
  const first = start("one");
  const second = start("two");
  finishCompletion(second, "Invalid response", "skip", "invalid JSON", "");
  finishCompletion(first, "Completed", "info", '{"insert":"x)"}', "x");
  const [a, b] = useCompletionLog.getState();
  assert.equal(JSON.parse(a.exchange.prompt).before, "one");
  assert.equal(a.exchange.response, '{"insert":"x)"}');
  assert.equal(a.exchange.insertion, "x");
  assert.equal(b.exchange.response, "invalid JSON");
  assert.equal(b.exchange.insertion, "");
  clearCompletionLog("one");
  clearCompletionLog("two");
});

test("late replies cannot restore cleared source or overwrite cancellation", () => {
  const exchange = { instructions: "Complete", prompt: "{}", maxOutputTokens: 128 };
  const id = logCompletion("one", "request", "info", exchange);
  finishCompletion(id, "Cancelled", "skip");
  finishCompletion(id, "Completed", "info", "late");
  assert.equal(useCompletionLog.getState()[0].exchange.response, undefined);
  const pending = logCompletion("one", "request", "info", exchange);
  clearCompletionLog("one");
  finishCompletion(pending, "Completed", "info", "late");
  assert.deepEqual(useCompletionLog.getState(), []);
});

test("history is bounded, merges repeated skips and clears only the selected project", () => {
  for (let i = 0; i < 205; i++) logCompletion("a", String(i));
  logCompletion("b", "Excluded", "skip");
  logCompletion("b", "Excluded", "skip");
  assert.equal(useCompletionLog.getState().length, 200);
  clearCompletionLog("a");
  assert.equal(useCompletionLog.getState().length, 1);
  assert.equal(useCompletionLog.getState()[0].repeats, 2);
  clearCompletionLog("b");
  assert.deepEqual(useCompletionLog.getState(), []);
});

test("failure messages never include gateway payloads or credentials", () => {
  for (const statusCode of [undefined, 401, 402, 403, 404, 429, 500]) {
    const error = Object.assign(new Error("private code and credentials"), { statusCode });
    assert.doesNotMatch(completionFailure(error), /private code|credentials/);
  }
});

test("cache, rate limit and cooldown are distinguishable without another request", async () => {
  const queue = completionQueue();
  const events = [];
  const report = (event, seconds) => events.push([event, seconds]);
  const ask = (before, generate) => queue.request(before, { before, after: "" }, 0, generate, report);
  await ask("a", async () => "bc");
  await ask("ab", assert.fail);
  await ask("d", async () => { throw { statusCode: 429 }; });
  await ask("e", assert.fail);
  assert.deepEqual(events.map(([event]) => event), ["cache", "failure", "backoff"]);
  assert.equal(events[1][1], 60);
});

test("summary correlates display and acceptance without resurrecting cleared rows", () => {
  const rows = () => useCompletionLog.getState().filter(row => row.root === "metrics");
  const stats = { delayMs: 0, rulesMs: 1, contextMs: 1 };
  const id = logCompletion("metrics", "request", "info", undefined, {...stats, mode:"Automatic"});
  logCompletion("metrics", "cached", "info", undefined, {...stats, mode:"Cached", shownMs: 10});
  updateCompletion(id, {shownMs:110, state:"Accepted"});
  assert.deepEqual(completionSummary(rows()), {median:60, accepted:1, shown:2, cached:1, requests:1});
  clearCompletionLog("metrics");
  updateCompletion(id, {state:"Dismissed"});
  assert.equal(rows().length, 0);
});
