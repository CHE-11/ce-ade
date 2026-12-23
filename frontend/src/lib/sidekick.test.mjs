import test from "node:test";
import assert from "node:assert/strict";
import { delegated, uniqueActivity, planConflict, ownsRequest } from "../components/Panels/SidekickPanel/sidekick-model.ts";

test("an incoming plan revision, replacement or removal conflicts with a draft",()=>{
  const draft={base:"a",turn:"1"};
  assert.equal(planConflict(draft,{markdown:"a",turnId:"1"}),false);
  assert.ok(planConflict(draft,{markdown:"b",turnId:"1"}));
  assert.ok(planConflict(draft,{markdown:"a",turnId:"2"}));
  assert.ok(planConflict(draft));
});
test("turn-bound questions never fall through to another turn",()=>{
  const r={turnId:"old",agent:"x",session:"main"};
  assert.equal(ownsRequest(r,"x","main","new"),false);
  assert.equal(ownsRequest({...r,turnId:null},"x","main"),true);
});
test("wait results retain their worker and summary",()=>{
  const tool={kind:"tool",turnId:"t"};
  const rows=delegated([{...tool,rawOutput:{agent_id:"a"}},{...tool,rawOutput:{status:{a:{completed:"done"}}}}]);
  assert.equal(rows[0].result,"done");
});

test("delegation is structured, turn-local and resistant to replay",()=>{
  const event={kind:"tool",turnId:"one",metadata:{agentId:"a",parentAgentId:"lead",status:"completed"}};
  const rows=delegated([event,event,{...event,metadata:{agentId:"a",status:"running"}},
    {...event,turnId:"two",metadata:{agentId:"a"}},{kind:"message",text:"spawn_agent"}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].parent,"lead");
  assert.equal(rows[0].status,"completed");
  assert.equal(rows[1].status,"Unknown");
});
test("timeline replaces replayed events and sorts recent first",()=>{
  assert.deepEqual(uniqueActivity([{key:"a",at:0},{key:"b",at:1},{key:"a",at:2}]),[{key:"a",at:2},{key:"b",at:1}]);
});
