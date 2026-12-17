import test from "node:test";
import assert from "node:assert/strict";
import { reviewRows, writableDrafts } from "./swarm-drafts.ts";
import { allowsSwarmDrafts, DEFAULT_ALWAYS_ASK } from "./agent-security.ts";

test("reviewed drafts require project editing rights even with default command approvals", () => {
  const allowed = permissionMode => allowsSwarmDrafts({permissionMode, alwaysAsk: [...DEFAULT_ALWAYS_ASK]});
  for (const mode of ["edit-project-ask", "read-anywhere-edit-project", "full-access"]) {
    assert.equal(allowed(mode), true);
  }
  for (const mode of ["read-only", "policy", "", "unknown"]) {
    assert.equal(allowed(mode), false);
  }
});

test("additional approval rules disable direct draft integration", () => {
  assert.equal(allowsSwarmDrafts({permissionMode: "full-access", alwaysAsk: ["edit"]}), false);
});

test("only selected proposals are applied and reviews follow their author", () => {
  const author = { id:"a", task:{file:"a.ts"}, draft:{status:"proposed"}, attempt:1 };
  const second = {...author, id:"b", task:{file:"b.ts"}};
  const reviewer = {reviewFor:1, attempt:1, result:"Check error handling"};
  const choices = {b:{selected:true}};
  const rows = reviewRows([author,second,reviewer],choices);
  assert.deepEqual(rows.map(r=>r.included),[false,true]);
  assert.equal(rows[0].reviewer,undefined);
  assert.equal(rows[1].reviewer,reviewer);
  second.draft = {status:"rejected"};
  assert.equal(reviewRows([second],choices)[0].included,false);
});

test("a replacement proposal inherits neither feedback, approval nor stale findings", () => {
  const updated = {id:"new",task:{file:"a.ts"},draft:{status:"proposed"},attempt:2};
  const [row] = reviewRows([updated,{reviewFor:0,attempt:1}],{old:{selected:true,feedback:"rewrite"}});
  assert.equal(row.included,false);
  assert.equal(row.choice,undefined);
  assert.equal(row.reviewer,undefined);
});

test("multi-file review keeps independent approval IDs and one revision owner",()=>{
  const drafts=["a.ts","b.ts"].map((file,i)=>({file,id:"attempt:"+i,status:"proposed"}));
  const author={id:"attempt",task:{file:"a.ts",files:["b.ts"]},attempt:1,drafts};
  const reviewer={reviewFor:0,attempt:1};
  const rows=reviewRows([author,reviewer],{"attempt:1":{selected:true}});
  assert.deepEqual(rows.map(r=>r.included),[false,true]);
  assert.deepEqual(rows.map(r=>r.worker.task.file),["a.ts","b.ts"]);
  assert.ok(rows.every(r=>r.index===0 && r.reviewer===reviewer));
});

test("automatic integration protects dirty assignments and skips stale proposals", () => {
  const proposal = file => ({ file, id:file, status:"proposed" });
  const workers = [
    { state:"done", drafts:[proposal("a"),proposal("b")] },
    { state:"done", drafts:[proposal("c"), {...proposal("d"),status:"applied"}] },
    { state:"failed", drafts:[proposal("e")] },
  ];
  assert.deepEqual(writableDrafts(workers, () => false), ["a","b","c"]);
  assert.deepEqual(writableDrafts(workers, file => file === "b"), ["c"]);
  assert.deepEqual(writableDrafts(workers, () => true), []);
});
