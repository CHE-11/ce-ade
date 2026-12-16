import test from "node:test";
import assert from "node:assert/strict";
import { measure, comparison, acceptRevision, childOwner, countTokens, delegationEstimate, queuedSessions, sessionSamples } from "./swarm-usage.ts";

test("before dispatch distinguish illustrative Codex usage from unknown providers", () => {
  const counts = {planner:1,worker:2,review:2};
  assert.deepEqual(delegationEstimate("codex",[],counts),{tokens:92717,sessions:5,sampleCount:0});
  assert.deepEqual(delegationEstimate("other",[],counts),{tokens:null,sessions:5,sampleCount:0});
});

test("paused estimates count reviews once per queued author and omit the finished planner", () => {
  const workers = [
    {id:"plan", state:"done"}, {state:"queued", task:{file:"a.ts", files:["b.ts"]}},
    {state:"queued", task:{}}, {state:"queued",reviewFor:2}, {id:"running", state:"running"},
  ];
  assert.deepEqual(queuedSessions(workers),{planner:0,worker:2,review:2});
  assert.deepEqual(sessionSamples(workers,{plan:{total:40},running:{total:100}}),[{role:"planner",tokens:40}]);
});

test("use the median per role and fall back to local samples for unobserved roles", () => {
  const samples = [10,10000,20].map(tokens=>({role:"worker", tokens}));
  samples.push({role:"review",tokens:5});
  const result=delegationEstimate("codex",samples,{planner:1,worker:2,review:1});
  assert.equal(result.tokens,15+40+5);
  assert.equal(result.sampleCount,4);
});

test("late recovery snapshots cannot rewind, reopen or replace another run", () => {
  const run={turnId:"turn-a",revision:4};
  assert.equal(acceptRevision(run,{...run,revision:5}),true);
  assert.equal(acceptRevision(run,{...run,revision:2}),false);
  assert.equal(acceptRevision(run,run),false);
  assert.equal(acceptRevision({...run,ended:99},{...run,revision:6}),false);
  assert.equal(acceptRevision(run,{turnId:"turn-b",revision:6}),false);
});

test("keeps different attempts on the same parent and ignores unrelated turns", () => {
  assert.equal(childOwner("swarm-turn-abc-def-3-2"),"turn-abc-def");
  assert.equal(childOwner("swarm-turn-abc-def-0-1"),"turn-abc-def");
  assert.equal(childOwner("turn-abc-def"),null);
  assert.equal(childOwner("swarm-turn-x-0"),null);
});

test("reported totals take precedence and incomplete data stays unknown", () => {
  assert.equal(countTokens({total:45,input:20,output:15}),45);
  assert.equal(countTokens({total:null,input:20,output:15}),35);
  assert.equal(countTokens({total:null,input:20,output:null}),null);
  assert.equal(countTokens(undefined),null);
});

test("comparison counts retries once, includes the lead and preserves negative savings",()=>{
  const run=measure(["lead","first","second","second"],{lead:{total:50},first:{total:26},second:{total:34}},
    {lead:{amount:1,currency:"USD"},first:{amount:2,currency:"USD"},second:{amount:1,currency:"USD"}},100);
  assert.deepEqual(comparison({tokens:90,cost:{amount:5,currency:"USD"},durationMs:200},run),
    {tokens:-20,amount:1,ms:100});
});

test("missing usage and different currencies never count as savings",()=>{
  const run=measure(["lead","worker"],{lead:{total:12}},
    {lead:{amount:1,currency:"USD"},worker:{amount:2,currency:"EUR"}},100);
  assert.equal(run.tokens,null);
  assert.equal(run.cost,null);
  assert.equal(comparison({tokens:20,cost:null,durationMs:100},run).tokens,null);
});
