import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../components/DashboardTab/insights.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const insights = {};
vm.runInNewContext(outputText, { exports: insights, require: () => ({}) });
const plain = (value) => JSON.parse(JSON.stringify(value));

const now = new Date(2026, 11, 27, 15, 30);
const at = (day, hour = 9) => +new Date(2026, 11, day, hour, 10);
const usage = (total = null, input = null, output = null) => ({ total, input, output, thought: null, cachedRead: null, cachedWrite: null });
const turn = (startedAt, more = {}) => ({
  turnId: `t${startedAt}`, startedAt, durationMs: 60_000, status: "done", model: "opus", prompt: "Fix it", usage: usage(), cost: null, toolCalls: {}, permissionRequests: 0, ...more,
});
const chat = (turns, more = {}) => ({ projectId: "p1", projectName: "App", agent: "claude", session: "one", turns, ...more });

test("saved stats join their project by owner, and removed projects stay visible", () => {
  const raw = (agent) => ({ agent, session: "s", turns: [turn(at(27))] });
  const rows = insights.statChats([
    ["chat-stats:id-1", { a: raw("claude"), b: null }],
    ["chat-stats:c:/old/site", { a: raw("codex") }],
    ["chat-stats:gone-id", { a: raw("pi") }],
    ["chat-stats:bad", []],
  ], [{ id: "one", name: "App", owner: "id-1" }], (value) => value);
  assert.deepEqual(plain(rows).map((row) => [row.projectId, row.projectName, row.agent]), [
    ["one", "App", "claude"], ["c:/old/site", "site", "codex"], ["gone-id", "Removed project", "pi"],
  ]);
});

test("turns land on their local day and hour, and running or older turns are left out", () => {
  const result = insights.buildInsights([
    chat([turn(at(20, 23)), turn(at(21, 0)), turn(at(27, 14)), turn(at(27, 15), { status: null })]),
    chat([turn(at(27, 9))], { agent: "codex" }),
  ], 7, "turns", now);
  assert.equal(result.days.length, 7);
  assert.equal(new Date(result.days[0]).getDate(), 21);
  assert.deepEqual(plain(result.series), [
    { agent: "claude", values: [1, 0, 0, 0, 0, 0, 1] }, { agent: "codex", values: [0, 0, 0, 0, 0, 0, 1] },
  ]);
  // December 27, 2026 is a Sunday, the last row of a week that starts on Monday.
  assert.equal(result.hours[6][14], 1);
  assert.equal(result.hours[6][9], 1);
  assert.equal(result.totals.turns, 3);
  assert.equal(result.previous.turns, 1);
});

test("tokens and cost count only what providers reported", () => {
  const result = insights.buildInsights([chat([
    turn(at(27, 1), { usage: usage(100) }),
    turn(at(27, 2), { usage: usage(null, 30, 20), cost: { amount: 0.5, currency: "USD" } }),
    turn(at(27, 3), { usage: usage(null, 30), status: "error" }),
    turn(at(27, 4), { cost: { amount: 0.25, currency: "USD" }, status: "cancelled" }),
    turn(at(27, 5), { cost: { amount: 9, currency: "EUR" } }),
  ])], 7, "tokens", now);
  const { tokens, tokenTurns, cost, costTurns, turns, done, stopped, failed } = result.totals;
  assert.deepEqual([tokens, tokenTurns, cost, costTurns, turns, done, stopped, failed], [150, 2, 0.75, 2, 5, 3, 1, 1]);
  assert.equal(result.currency, "USD");
  assert.equal(result.projects[0].value, 150);
  assert.equal(result.projects[0].turns, 2);
});

test("breakdowns are ranked and name chats by their prompt or session", () => {
  const result = insights.buildInsights([
    chat([turn(at(26), { toolCalls: { read: 3, edit: 1 } })]),
    chat([turn(at(26), { toolCalls: { read: 1 }, model: null, prompt: "" }), turn(at(27), { model: null, prompt: "" })], { projectId: "p2", projectName: "Site", session: "two" }),
  ], 7, "turns", now);
  assert.deepEqual(plain(result.projects).map((row) => [row.label, row.value]), [["Site", 2], ["App", 1]]);
  assert.deepEqual(plain(result.models).map((row) => [row.label, row.value]), [["Default model", 2], ["opus", 1]]);
  assert.deepEqual(plain(result.tools).map((row) => [row.id, row.value]), [["read", 4], ["edit", 1]]);
  assert.deepEqual(plain(result.chats).map((row) => [row.label, row.value]), [["two", 2], ["Fix it", 1]]);
});

test("no comparison is made when a full chat may have dropped older turns", () => {
  const recent = Array.from({ length: 200 }, (_, index) => turn(at(25) + index));
  assert.equal(insights.buildInsights([chat(recent), chat([turn(at(16))], { session: "old" })], 7, "turns", now).previous, null);
  assert.equal(insights.buildInsights([chat([turn(at(16)), turn(at(27))])], 7, "turns", now).previous.turns, 1);
  assert.equal(insights.buildInsights([chat([turn(at(27))])], 7, "turns", now).previous, null);
});

test("days follow the calendar across month ends", () => {
  const days = plain(insights.dayStarts(30, new Date(2026, 2, 15, 12))).map((day) => new Date(day));
  assert.equal(days.length, 30);
  assert.ok(days.every((day) => day.getHours() === 0));
  assert.deepEqual([days[0].getMonth(), days[0].getDate(), days.at(-1).getDate()], [1, 14, 15]);
  assert.equal(new Set(days.map(String)).size, 30);
});

test("axis values are round and always cover the largest bar", () => {
  assert.deepEqual(plain(insights.axisTicks(0, "turns")), [0, 1]);
  assert.deepEqual(plain(insights.axisTicks(2, "turns")), [0, 1, 2]);
  assert.deepEqual(plain(insights.axisTicks(37, "turns")), [0, 20, 40]);
  assert.deepEqual(plain(insights.axisTicks(50 * 60_000, "time")).map((ms) => ms / 60_000), [0, 30, 60]);
  assert.deepEqual(plain(insights.axisTicks(0.9, "cost")), [0, 0.5, 1]);
  for (const measure of ["turns", "time", "tokens", "cost"]) {
    for (const max of [0.03, 1, 7, 99, 1234, 5e6, 9e9]) {
      const ticks = plain(insights.axisTicks(max, measure));
      assert.ok(ticks.at(-1) >= max && ticks.length <= 5, `${measure} ${max}: ${ticks}`);
    }
  }
});

test("change labels need something to compare with", () => {
  assert.equal(insights.changeLabel(12, 10), "+20%");
  assert.equal(insights.changeLabel(5, 10), "−50%");
  assert.equal(insights.changeLabel(10, 10), "No change");
  assert.equal(insights.changeLabel(10, 0), "");
  assert.equal(insights.changeLabel(10, undefined), "");
});

test("daily outcomes, token composition and efficiency ratios aggregate accurately", () => {
  const result = insights.buildInsights([chat([
    turn(at(27, 9), { durationMs: 30_000, status: "done", toolCalls: { read: 2, edit: 1 }, permissionRequests: 1, usage: { total: 100, input: 40, output: 30, thought: 10, cachedRead: 20, cachedWrite: null } }),
    turn(at(27, 10), { durationMs: 90_000, status: "error", toolCalls: { read: 1 }, permissionRequests: 0, usage: { total: 50, input: 30, output: 20, thought: null, cachedRead: null, cachedWrite: null } }),
  ])], 7, "turns", now);
  assert.deepEqual(plain(result.dailyOutcomes[6]), { done: 1, stopped: 0, failed: 1 });
  assert.deepEqual(plain(result.tokenBreakdown), { input: 70, cachedRead: 20, output: 50, thought: 10, total: 150 });
  assert.deepEqual(plain(result.efficiency), { completionRate: 50, avgDurationMs: 60_000, toolsPerTurn: 2, approvalsPerTurn: 0.5 });
});
