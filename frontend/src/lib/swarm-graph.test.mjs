import test from "node:test";
import assert from "node:assert/strict";
import { taskGraph, taskStatus, nodeWidth, nodeHeight } from "./swarm-graph.ts";

function worker(state, ...after) {
  return { state, task: { after } };
}

test("independent work branches from the planner and joins at a shared dependent", () => {
  const workers = [worker("done"), worker("done"), worker("running"), worker("queued", 1, 2)];
  const { nodes, edges } = taskGraph(workers);
  assert.deepEqual(nodes.map(n => n.rank), [0,1,1,2]);
  assert.deepEqual(nodes[0].next, [1,2]);
  assert.deepEqual(nodes[3].waiting, [2]);
  assert.equal(taskStatus(workers,nodes[3],false), "waiting");
  assert.equal(edges.length,4);
});

test("blocked branches expose the upstream cause once, even through a diamond", () => {
  const workers = [worker("done"), worker("failed"), worker("blocked",1), worker("queued",1), worker("queued",2,3)];
  const {nodes} = taskGraph(workers);
  assert.deepEqual(nodes[4].blockers,[1]);
  assert.equal(taskStatus(workers,nodes[4],true),"blocked");
  workers[1].state="done";
  workers[2].state="cancelled";
  assert.deepEqual(taskGraph(workers).nodes[4].blockers,[2]);
});

test("ready tasks distinguish paused dispatch from waiting for a worker", () => {
  const workers = [worker("done"),worker("queued")];
  const node = taskGraph(workers).nodes[1];
  assert.equal(taskStatus(workers,node,true),"paused");
  assert.equal(taskStatus(workers,node,false),"queued");
});

test("all eight parallel assignments fit the canvas without intersecting", () => {
  const workers = [worker("done"),...Array.from({length:8},()=>worker("running"))];
  const {nodes,width,height} = taskGraph(workers);
  for (const a of nodes) {
    assert.ok(a.x>=0 && a.x+nodeWidth<=width && a.y>=0 && a.y+nodeHeight<=height);
    for (const b of nodes.slice(a.index+1)) {
      assert.ok(Math.abs(a.x-b.x)>=nodeWidth || Math.abs(a.y-b.y)>=nodeHeight);
    }
  }
});

test("long dependencies bypass intermediate nodes and malformed links are ignored", () => {
  const {edges,nodes}=taskGraph([worker("done"),worker("done"),worker("done",1),worker("queued",1,2,2,10,-1,3)]);
  assert.deepEqual(nodes[3].parents,[1,2]);
  assert.match(edges.find(e=>e.from===1 && e.to===3).path,/H/);
  assert.equal(taskGraph([]).nodes.length,0);
});
