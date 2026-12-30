import test from "node:test";
import { quotaLeft } from "./runaway-config.ts";
test("Runaway quota excludes paid and local readings",()=>{
  const left=(...windows)=>quotaLeft({status:"ok",todayTokens:100,windows});
  assert.equal(left(),null);
  assert.equal(left({id:"plan",used:3,limit:4},{id:"pay-as-you-go",usedPercent:100}),25);
  assert.equal(left({unlimited:true,usedPercent:0}),null);
  assert.equal(left({usedPercent:100}),0);
});
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { runtimeAgents, selectableAgents } from "./agent-models.ts";
import { countdown, createUsageStore, meter } from "./provider-usage.ts";

test("only enabled Settings providers are listed in saved order", () => {
  const known = ["codex","pi","grok-build","local","pi"];
  const selected = (enabled) => selectableAgents(runtimeAgents(known), enabled, ["local","pi"]);
  assert.deepEqual(selected(["pi","local","removed"]), ["local","pi"]);
  assert.deepEqual(selected([]), []);
  assert.deepEqual(selected(["pi","removed"]), ["pi"]);
  assert.deepEqual(selected(null), ["local","pi","codex","grok-build"]);
  assert.deepEqual(selected(["pi","grok-build","local"]), ["local","pi","grok-build"]);
});

test("quota meters preserve zero, unknown and unlimited with reset boundaries", () => {
  assert.equal(meter({usedPercent:0}, false).text, "0%");
  assert.equal(meter({usedPercent:null}, true).text, "Unavailable");
  assert.equal(meter({usedPercent:100}, true).text, "0%");
  assert.equal(meter({usedPercent:25,used:25,limit:100}, true).text, "75 / 100 · 75%");
  assert.match(meter({usedPercent:50,used:50.08,limit:100,unit:"USD"}, false).text, /\$50\.08 \/ \$?100\.00.* · 50%/);
  assert.equal(meter({unlimited:true}, false).text, "Unlimited");
  assert.equal(countdown(-1), "Reset due");
  assert.equal(countdown(90000000), "1d 1h");
});

test("two panels share probes, queue turn updates and isolate stale responses", async t => {
  globalThis.window = new EventTarget();
  const calls = [];
  const store = createUsageStore(name => new Promise(resolve => calls.push({ name, resolve })));
  const one = store.watch(["codex","custom"]);
  const two = store.watch(["codex"]);
  let three;
  t.after(() => { one(); two(); three?.(); delete globalThis.window; });
  store.refresh("codex");
  assert.deepEqual(calls.map(c => c.name), ["codex"]);
  window.dispatchEvent(new CustomEvent("ce-ade:usage-changed",{detail:"codex"}));
  calls[0].resolve({status:"ok", windows:[], plan:"one"});
  await flush();
  assert.equal(calls.length,2);
  calls[1].resolve({status:"failed"});
  await flush();
  assert.equal(store.snapshot().get("codex").data.plan, "one");
  assert.equal(store.snapshot().get("codex").stale,true);
  one();
  store.refresh("codex");
  two();
  window.dispatchEvent(new CustomEvent("ce-ade:usage-changed",{detail:"codex"}));
  assert.equal(calls.length,3);
  three = store.watch(["codex"]);

  calls[3].resolve({status:"ok", windows:[], plan:"new"});
  calls[2].resolve({status:"ok", windows:[], plan:"old"});
  await flush();
  assert.equal(store.snapshot().get("codex").data.plan,"new");
});

test("only watched report clients refresh and disabled names cannot request data", async t => {
  globalThis.window = new EventTarget();
  const calls = [];
  const store = createUsageStore(async name => {
    calls.push(name);
    return {status:"unavailable",windows:[]};
  });
  const stop = store.watch(["claude","grok-build"]);
  t.after(() => { stop(); delete globalThis.window; });
  store.refresh("copilot");
  await flush();
  assert.deepEqual(calls,["claude","grok-build"]);
  stop();
  const next = store.watch(["copilot"]);
  try {
    window.dispatchEvent(new CustomEvent("ce-ade:usage-changed",{detail:"claude"}));
    await flush();
    assert.deepEqual(calls,["claude","grok-build","copilot"]);
    assert.equal(store.snapshot().has("claude"),false);
  } finally { next(); }
});

test("local session access is opt in and late results are discarded after disabling", async t => {
  globalThis.window = new EventTarget();
  const probes = [];
  const store = createUsageStore((name, local) => new Promise(resolve => probes.push({ name, local, resolve })));
  const stop = store.watch(["claude"]);
  t.after(() => { stop(); delete globalThis.window; });
  store.setLocalSessions(true);
  store.setLocalSessions(false);
  assert.deepEqual(probes.map(p => p.local), [false, true, false]);
  probes[2].resolve({ status: "unavailable", windows: [] });
  probes[1].resolve({ status: "ok", windows: [], recentTokens: 123 });
  probes[0].resolve({ status: "unavailable", windows: [] });
  await flush();
  assert.equal(store.snapshot().get("claude").data.recentTokens, undefined);
});

test("visible intervals refresh once and stop after the last viewer leaves", async t => {
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
  t.mock.timers.enable({apis:["Date","setInterval"],now:1000000});
  let calls = 0;
  const store = createUsageStore(async () => {
    calls++;
    return {status:"ok",windows:[{resetsAt:1060000}]};
  });
  const stop = store.watch(["claude"]);
  await flush();
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(calls,2);
  t.mock.timers.tick(300000);
  await flush();
  assert.equal(calls,3);
  stop();
  t.mock.timers.tick(600000);
  assert.equal(calls,3);
});
