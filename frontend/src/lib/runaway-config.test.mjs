import assert from "node:assert/strict";
import test from "node:test";
import {move,invalidProvider,invalidSetup} from "./runaway-config.ts";
function provider(n,agent="codex"){
  return {agent,star:0,combos:Array.from({length:n},(_,i)=>({model:"model"+i,thinking:"low"}))};
}
test("limits apply independently, including the star",()=>{
  for(const n of [0,11])assert.ok(invalidProvider(provider(n)));
  for(const n of [1,10])assert.equal(invalidProvider(provider(n)),"");
  const providers=[provider(10),provider(10,"claude")];
  assert.equal(invalidSetup({providers,goals:[{text:"Build",targets:[{path:"a"}]}]}),"");
  assert.deepEqual(move(providers,1,0),[providers[1],providers[0]]);
});
test("same model may use two efforts but must have one valid star",()=>{
  const p=provider(1);
  p.combos.push({...p.combos[0]});
  assert.ok(invalidProvider(p));
  p.combos[1].thinking="high";
  assert.equal(invalidProvider(p),"");
  p.star=2;
  assert.ok(invalidProvider(p));
});
