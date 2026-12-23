import test from "node:test";
import assert from "node:assert/strict";
import {setImmediate as tick} from "node:timers/promises";
import {chatRouter, timelineHistory} from "./paseo-chat.mjs";

function fixture(cwd = "/work") {
  const frames = [], calls = [];
  let listener;
  const agent = {
    id:"a", address:{serverId:"server"}, options:{approval_policy:"on-request"},
    refresh:async () => ({agent:{id:"a",cwd,provider:"codex",model:"m"}}),
    send:async text => calls.push(text),
    reload:async () => calls.push("reload"),
    respondToPermission:async value => calls.push(value),
    timeline:{
      subscribe(fn) { listener = fn; return {ready:Promise.resolve(),release:async () => calls.push("release")}; },
      refetch:async () => ({agentId:"a",entries:[{item:{type:"assistant_message",text:"saved"}}]})
    }
  };
  const client = {providers:{listModels:async () => ({models:[{id:"m"}]})},cancelAgent:async id => calls.push("cancel-" + id),agents:{create:async () => agent,ref:() => agent}};
  const route = chatRouter({acquire:async () => client},"/work","server",{provider:"codex/m"},f => frames.push(f));
  return {frames,calls,send:data => route({job:"j",...data}),
    event:(type,data) => listener({agentId:"a",event:{type,turnId:"t",provider:"codex",...data}})};
}

test("waits for durable binding, streams once and releases", async () => {
  const {send,event,frames,calls} = fixture();
  send({op:"start",prompt:"hello"});
  await tick();
  assert.equal(frames[0].created,"a");
  assert.deepEqual(calls,[]);
  send({op:"saved"});
  await tick();
  event("turn_started");
  event("timeline",{item:{type:"assistant_message",text:"hi"}});
  event("turn_completed");
  await tick();
  assert.equal(frames[1].update.content.text,"hi");
  assert.equal(frames.at(-1).status,"done");
  assert.deepEqual(calls,["hello","release"]);
});

test("resume, answer once, and interrupt through cancelAgent", async () => {
  const {send,event,calls,frames} = fixture();
  send({op:"start",agentId:"a",prompt:"go"});
  await tick();
  event("turn_started");
  event("permission_requested",{request:{id:"p"}});
  send({op:"answer",id:"p",allow:false});
  send({op:"answer",id:"p",allow:true});
  send({op:"stop"});
  await tick();
  assert.deepEqual(calls,["go",{requestId:"p",response:{behavior:"deny"}},"cancel-a","release"]);
  assert.equal(frames.at(-1).status,"cancelled");
});

test("reads the projected timeline without sending", async () => {
  const {send,frames,calls} = fixture();
  send({op:"history",agentId:"a",limit:5});
  await tick();
  assert.equal(frames[0].history[0].text,"saved");
  assert.deepEqual(calls,[]);
});

test("rejects a mismatched project before sending", async () => {
  const {send,frames,calls} = fixture("/other");
  send({op:"start",agentId:"a",prompt:"go"});
  await tick();
  assert.equal(frames[0].status,"error");
  assert.deepEqual(calls,[]);
});
test("provider refresh never creates an agent", async () => {
  const {send,frames,calls}=fixture();
  send({op:"models"});
  await tick();
  assert.deepEqual(frames,[{job:"j",models:["m"]}]);
  assert.deepEqual(calls,[]);
});

test("stop before durable binding prevents prompt submission", async () => {
  const {send,frames,calls}=fixture();
  send({op:"start",prompt:"go"});
  await tick();
  send({op:"stop"});
  await tick();
  assert.deepEqual(calls,[]);
  assert.equal(frames.at(-1).status,"cancelled");
});

test("projected history pages preserve order and collapse overlapping keys", async () => {
  const row = seqStart => ({seqStart,item:{type:"assistant_message",text:String(seqStart)}});
  const agent = {id:"a",timeline:{refetch:async ({direction}) => ({
    agentId:"a",epoch:"v",startCursor:{epoch:"v",seq:2},hasOlder:direction==="tail",
    entries:direction==="tail" ? [row(2),row(3)] : [row(1),row(2)]
  })}};
  assert.deepEqual((await timelineHistory(agent,3)).map(i => i.timelineId),["v-1","v-2","v-3"]);
  agent.timeline.refetch = async () => ({agentId:"a",gap:true});
  await assert.rejects(timelineHistory(agent,3), /Timeline changed/);
});
