import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { pickerLimits, remoteUsageStore } from "./provider-usage.ts";

const now = 1800000000000;
const limit = (id, label, minutes = 60) => ({ id, label, usedPercent: 100, resetsAt: now + minutes * 60000 });
const reading = (...windows) => ({ data: { status: "ok", measuredAt: now, windows } });
const weekly = limit("seven_day", "Weekly limit", 120);
const short = limit("five_hour", "5-hour limit");
const opus = limit("seven_day_opus", "Weekly limit · Opus", 180);
const models = [{ id: "claude-opus-4-6" }, { id: "claude-sonnet-4-5" }];
const claude = (r, at = now) => pickerLimits("claude", r, models, at);

test("all applicable windows block through the last reset; display rounding is not a limit", () => {
  const result = claude(reading(weekly, short, opus));
  assert.equal(result.provider.disabled, true);
  assert.match(result.provider.note, /Weekly limit · 2h/);
  assert.match(result.provider.detail, /5-hour limit/);
  assert.match(result.model(models[0].id).note, /3h/);
  assert.match(result.model(models[1].id).note, /2h/);
  assert.equal(claude(reading({ ...weekly, usedPercent: 99.99 }, { ...short, resetsAt: now })), undefined);
  assert.equal(pickerLimits("grok-build", reading({ id: "plan", label: "Monthly", used: 30, limit: 30 }), [], now).provider.disabled, true);
});

test("model-only limits don't suppress other models or unrelated usage", () => {
  const result = claude(reading(opus));
  assert.equal(result.provider, undefined);
  assert.equal(result.model(models[0].id).disabled, true);
  assert.equal(result.model(models[1].id), undefined);
  const all = claude(reading(opus, limit("seven_day_sonnet", "Sonnet")));
  assert.equal(all.provider.disabled, true);
  assert.match(all.provider.note, /1h/);
  const spark = pickerLimits("codex", reading(limit("codex-spark-primary", "Spark · 5-hour limit")), [], now);
  assert.equal(spark.model("gpt-5.3-codex-spark").disabled, true);
  assert.equal(spark.model("gpt-5.3-codex"), undefined);
  const groups = pickerLimits("antigravity", reading(limit("3p-5h", "Claude and GPT models · 5-hour limit")), [], now);
  assert.ok(groups.model("claude-opus-4"));
  assert.ok(groups.model("gpt-5"));
  assert.equal(groups.model("gemini-3"), undefined);
  assert.equal(pickerLimits("copilot", reading(limit("completions", "Completions")), [], now), undefined);
});

test("paid overage stays selectable; stale, unlimited and missing readings never lock a picker", () => {
  const paid = reading(weekly, opus);
  paid.data.paidOverage = true;
  const result = claude(paid);
  assert.equal(result.provider.note, "Using Paid Overage");
  assert.equal(result.model(models[0].id).disabled, false);
  assert.equal(claude(reading({ ...weekly, unlimited: true }, limit("extra", "Extra usage"))), undefined);
  const monthly = reading(limit("plan", "Monthly limit"), { ...limit("pay-as-you-go", "Paid"), usedPercent: 80 });
  assert.equal(pickerLimits("grok-build", monthly, [], now).provider.disabled, false);
  monthly.data.paidOverage = false;
  assert.equal(pickerLimits("grok-build", monthly, [], now).provider.disabled, true);
  assert.equal(claude({ data: { ...paid.data, status: "failed" } }), undefined);
  assert.equal(claude({ ...paid, stale: true }), undefined);
  assert.equal(claude(paid, now + 301000), undefined);
  assert.equal(claude(undefined), undefined);
});

test("remote refresh at each reset keeps a later blocking window and then restores availability", async t => {
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now });
  const rows = [limit("five_hour", "5-hour limit", 1), limit("seven_day", "Weekly limit", 2)];
  let calls = 0;
  const store = remoteUsageStore({ client: { async call() {
    calls++;
    return { measuredAt: Date.now(), exhausted: rows.filter(row => row.resetsAt > Date.now()), paidOverage: false };
  } } });
  const stop = store.watch(["claude"]);
  try {
    const check = () => claude(store.snapshot().get("claude"), Date.now());
    await flush();
    assert.match(check().provider.note, /Weekly limit · 2m/);
    t.mock.timers.tick(60000);
    await flush();
    assert.match(check().provider.note, /Weekly limit · 1m/);
    t.mock.timers.tick(60000);
    await flush();
    assert.equal(check(), undefined);
    assert.equal(calls, 3);
  } finally { stop(); }
});

test("remote limits belong to one Agent session, including ISO dates and reconnects", async t => {
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
  const calls = [];
  const session = rows => ({ client: { async call(op, params) {
    calls.push([op, params]);
    return { measuredAt: now, exhausted: rows, paidOverage: false };
  } } });
  const first = session([{ id: weekly.id, label: weekly.label, resetDate: new Date(weekly.resetsAt).toISOString() }]);
  const a = remoteUsageStore(first);
  assert.equal(remoteUsageStore(first), a);
  const b = remoteUsageStore(session([]));
  const stopA = a.watch(["claude"]), stopB = b.watch(["claude"]);
  try {
    await flush();
    window.dispatchEvent(new CustomEvent("ce-ade:usage-changed", { detail: "claude" }));
    assert.deepEqual(calls, Array(2).fill(["pickerQuota", { provider: "claude" }]));
    assert.match(claude(a.snapshot().get("claude")).provider.note, /2h/);
    assert.equal(claude(b.snapshot().get("claude")), undefined);
  } finally { stopA(); stopB(); }
});
