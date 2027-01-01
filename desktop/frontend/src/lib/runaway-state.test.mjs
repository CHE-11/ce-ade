import assert from "node:assert/strict";
import test from "node:test";
import {newer} from "./runaway-config.ts";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import {create} from "zustand";

test("multiple panels share a single scheduler subscription and reconnect to pending approvals",async()=>{
  const source=await readFile(new URL("./stores/runaway.ts",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const exports={},calls=[],handlers={};
  let subscriptions=0;
  const modules={
    zustand:{create},
    "../runaway-config":{newer},
    "@tauri-apps/api/event":{listen:async (name,fn)=>{subscriptions++; handlers[name]=fn;}},
    "../git-client":{runaway:async action=>{calls.push(action);return {id:"r",revision:1,phase:"Working"};}},
  };
  const window=new EventTarget();
  vm.runInNewContext(outputText,{exports,window,require:key=>modules[key]});
  exports.connectRunaway();
  exports.connectRunaway();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(subscriptions,2);
  assert.deepEqual(calls,["snapshot"]);
  const state=exports.useRunaway.getState;
  handlers["runaway-requests"]({payload:{id:"r",revision:2,requests:[{turnId:"t"}]}});
  assert.equal(state().run.requests[0].turnId,"t");
  handlers["runaway-state"]({payload:{id:"r",revision:3,phase:"Paused"}});
  handlers["runaway-state"]({payload:{id:"r",revision:2,phase:"Working"}});
  assert.equal(state().run.phase,"Paused");
  await state().command("resume");
  await state().command("stop");
  assert.deepEqual(calls,["snapshot","resume","stop"]);
});
test("reconnected panels reject late progress after pause, stop and recovery",()=>{
  for(const phase of ["Paused","Stopped","Interrupted"]){
    const current={phase,revision:9};
    assert.equal(newer(current,{revision:8}),false);
    assert.equal(newer(current,{revision:9}),false);
    assert.equal(newer(current,{revision:10}),true);
    assert.equal(newer(null,current),true);
  }
});
