import test from "node:test";
import assert from "node:assert/strict";
import { stats, investigate, tasks } from "./code-graph-benchmark.mjs";

test("nearest rank p95 and median keep small samples honest",()=>{
  assert.deepEqual(stats([4,1,2,3]),{n:4,median:2.5,p95:4});
  assert.equal(stats(Array.from({length:20},(_,i)=>i)).p95,18);
  for(const row of [[],[NaN],[Infinity],[-1]]) assert.throws(()=>stats(row));
});

test("separate scans and page reads, deduplicate pages and count UTF-8",()=>{
  const task=["fixture","prompt",["α","β"],[["a","α",2],["a","β"]]];
  const result=investigate(task,["a","b"],p=>p==="a"?["αβ","α"]:[]);
  assert.equal(result.complete,true);
  assert.equal(result.scanned,4);
  assert.equal(result.searchCalls,2);
  assert.equal(result.fileReads,1);
  assert.equal(result.bytes,Buffer.byteLength('[["a",1,"αβ"],["a",2,"α"]][["a",1,"αβ"]]αβ\nα'));
  assert.equal(result.inferenceMs,null);
  assert.deepEqual(result.answers[0].locations,[1,2]);
});

test("graph evidence is scoped, paged and scored against the same source",()=>{
  const task=["fixture","prompt",["needle"],[["a","needle"]]];
  const graph=[{items:[{path:"a",line:1},{path:"a",line:2}]}];
  const result=investigate(task,["a"],()=>["needle"],graph);
  assert.equal(result.complete,true);
  assert.equal(result.graphCalls,1);
  assert.equal(result.fileReads,1);
  assert.equal(result.searchCalls,0);
  const inline=investigate(task,["a"],()=>{throw Error("unexpected read")},[{items:[{path:"a",line:4,site:"needle"}]}]);
  assert.equal(inline.complete,true);
  assert.equal(inline.fileReads,0);
  assert.deepEqual(inline.answers[0].locations,[4]);
  assert.throws(()=>investigate(task,[],()=>[],graph),/Invalid graph location/);
  assert.equal(investigate(task,["a"],()=>["needle"],[]).complete,false);
});

test("missing or misplaced evidence fails even with identical symbol names",()=>{
  for(const task of tasks) assert.equal(investigate(task,[],()=>[]).complete,false);
  const task=["fixture","prompt",["needle"],[["a","needle",2]]];
  assert.equal(investigate(task,["a","b"],()=>["needle"]).complete,false);
  assert.equal(investigate(task,["b"],()=>["needle","needle"]).complete,false);
});
