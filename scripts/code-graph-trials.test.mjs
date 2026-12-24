import test from "node:test";
import assert from "node:assert/strict";
import {measureTurn,compareTrials} from "./code-graph-trials.mjs";

const a = {id:"a",start:1,end:6,bytes:80}, b = {id:"b",start:3,end:8,bytes:120};
const rows = Array.from({length:20},(_,i)=>({
  task:"ipc", digest:"abc",provider:"test",model:"test",machine:"local",profile:"dev",
  permissions:"read",codeMode:"off",promptHash:"1",cache:"warm",sample:i>>1,enabled:!!(i%2),
  calls:i%2?[a]:[a,b],correct:true,elapsedMs:i%2?10:20
}));

test("overlap and duplicate events cannot inflate local time or imply inference",()=>{
  const turn = measureTurn({...rows[0],calls:[b,a,a]});
  assert.equal(turn.localMs,7);
  assert.equal(turn.discoveryCalls,2);
  assert.equal(turn.sourceBytes,200);
  assert.equal(turn.inferenceMs,null);
  assert.throws(()=>measureTurn({...rows[0],calls:[a,{...a,end:7}]}));
});

test("counts graph calls and batch members separately and rejects aborted trials",()=>{
  const turn=measureTurn({...rows[0],calls:[{...a,kind:"graph"},{...b,kind:"readMany",members:5}]});
  assert.equal(turn.graph,1);
  assert.equal(turn.readManyMembers,5);
  assert.equal(turn.discoveryCalls,2);
  const result=compareTrials([{...rows[0],outcome:"cancelled"},...rows.slice(1)]);
  assert.equal(result.outcomes.cancelled,1);
  assert.equal(result.meetsTargets,false);
});

test("gates require paired controls with the same digest and preserved accuracy",()=>{
  const result=compareTrials(rows);
  assert.equal(result.meetsTargets,true);
  assert.equal(result.summary.inputTokens.graph,null);
  assert.throws(()=>compareTrials(rows.slice(1)),/pairs/);
  assert.throws(()=>compareTrials([...rows,rows[0]]),/repeated/);
  assert.throws(()=>compareTrials([{...rows[0],digest:"changed"},...rows.slice(1)]),/conditions/);
  assert.equal(compareTrials([...rows.slice(0,-1),{...rows.at(-1),correct:false}]).meetsTargets,false);
});
