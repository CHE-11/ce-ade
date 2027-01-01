import assert from "node:assert/strict";
import test from "node:test";
import { acceptCheap, cheapTotals } from "./cheap-routing.ts";

test("stale, foreign and late stage updates cannot replace a run", () => {
  const run = { project: "/one", session: "same", agent: "codex", turnId: "t", status: "running", revision: 1 };
  const next = { ...run, revision: 2, status: "done" };
  assert.equal(acceptCheap(run, next), true);
  assert.equal(acceptCheap(run, run), false);
  for (const change of [{ project: "/two" }, { turnId: "other" }, { agent: "other" }, { session: "other" }]) {
    assert.equal(acceptCheap(run, { ...next, ...change }), false);
  }
  assert.equal(acceptCheap(next, { ...run, revision: 3 }), false);
});

test("include planner, retries and final review once, and suppress incomplete estimates", () => {
  const lead = { model: "lead", price:[2, 6], usage:{input:100, output:20, total:120, thought:10} };
  const worker = { ...lead, model:"light", price:[1, 2] };
  const stages = [lead, worker, worker, lead];
  const totals = cheapTotals(stages, "lead", u => u);
  assert.equal(totals.usage.total, 480);
  assert.equal(totals.usage.thought, 40);
  assert.deepEqual(totals.estimate, { cost: 0.00092, baseline: 0.00128 });
  assert.equal(cheapTotals([lead, {...worker, price:null}], "lead", u => u).estimate, null);
  assert.equal(cheapTotals(stages, "lead", () => null).estimate, null);
});
