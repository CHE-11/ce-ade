import test from "node:test";
import assert from "node:assert/strict";
import { checkoutActions } from "../components/Panels/SidekickPanel/sidekick-model.ts";
test("only eligible clean checkouts offer removal",()=>{
  const row={branch:"topic",main:false,locked:null,external:false,prunable:null,missing:false};
  assert.equal(checkoutActions(row,true).remove,true);
  assert.equal(checkoutActions(row,false).remove,false);
  for(const patch of [{main:true},{external:true},{locked:""},{missing:true},{prunable:"missing"},{branch:"swarm/x"},{branch:""}])
    assert.equal(checkoutActions({...row,...patch},true).remove,false);
  assert.equal(checkoutActions({...row,external:true},true).lock,false);
});
