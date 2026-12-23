import test from "node:test";
import assert from "node:assert/strict";
import {localClient, discoverCodex, observeTurn, textConversation} from "./paseo-bridge.mjs";

function simulatedChat(id, frames, fault) {
  const owner = {projectId:id, sessionId:"chat-"+id, id, serverId:"local", provider:"codex/model", cwd:id};
  let emit, count = 0;
  const agent = {
    id, address:{serverId:"local"}, options:{sandbox_mode:"read-only",approval_policy:"never"},
    refresh:async()=>({agent:{id,cwd:id,provider:"codex",model:"model"}}),
    timeline:{subscribe(fn){
      emit = fn;
      if (fault === "replay") emit({});
      return {ready:Promise.resolve(),release(){}};
    }},
    async run(prompt) {
      count++;
      const turnId = "t"+count;
      const event = type => ({agentId:id,event:{type,provider:"codex",turnId}});
      emit(event("turn_started"));
      if (fault === "loss") throw Error("Delivery unknown");
      if (fault === "replacement") emit({type:"agent.timeline.replacement"});
      if (fault === "foreign") emit({...event("timeline"), agentId:"other"});
      if (fault === "duplicate") emit(event("turn_started"));
      emit(event("turn_completed"));
      return {status:"idle",lastMessage:prompt};
    },
  };
  return {owner, ...textConversation(agent,owner,frame=>frames.push(frame)), count:()=>count};
}

test("parallel conversations retain their original projects across follow-ups", async () => {
  const frames = [];
  const a = simulatedChat("a",frames), b = simulatedChat("b",frames);
  const first = a.send("1","first");
  a.owner.projectId = "b";
  await assert.rejects(a.send("2","overlap"), /blocked/);
  await Promise.all([first,b.send("1","second")]);
  await assert.rejects(a.send("1","retry"), /blocked/);
  await a.send("2","follow-up");
  assert.deepEqual(frames.map(f=>[f.projectId,f.sessionId,f.turnId,f.text]).sort(),[
    ["a","chat-a","t1","first"],["a","chat-a","t2","follow-up"],["b","chat-b","t1","second"],
  ]);
});

test("replay, changed ownership, duplicate starts, timeline gaps and uncertain delivery block retries", async () => {
  for (const fault of ["replay","foreign","duplicate","replacement","loss"]) {
    const frames = [];
    const chat = simulatedChat("a",frames,fault);
    await assert.rejects(chat.send("1","first"));
    assert.equal(chat.status(),"interrupted");
    await assert.rejects(chat.send("2","second"), /blocked/);
    assert.equal(chat.count(),fault === "replay" ? 0 : 1);
    assert.deepEqual(frames,[]);
  }
});

test("abort and deadline cover stalled refresh without submitting a turn", async () => {
  const owner = {id:"a"};
  const agent = {refresh:()=>new Promise(()=>{})};
  const keepAlive = setTimeout(()=>{},1000);
  try {
    await assert.rejects(observeTurn(agent,"",()=>{},{owner, timeoutMs:15}),{name:"TimeoutError"});
    const controller = new AbortController();
    const turn = observeTurn(agent,"",()=>{},{owner,signal:controller.signal});
    controller.abort();
    await assert.rejects(turn,{name:"AbortError"});
  } finally {
    clearTimeout(keepAlive);
  }
});

test("reject a different provider even when the session, model and policy match", async () => {
  const owner = {id:"a",cwd:"repo",serverId:"s",provider:"codex/model"};
  const agent = {id:"a", address:{serverId:"s"},
    options:{sandbox_mode:"read-only",approval_policy:"never"},
    refresh:async()=>({agent:{...owner,provider:"other",model:"model"}})};
  await assert.rejects(observeTurn(agent,"",()=>{},{owner}),/ownership/);
});

test("drain timeline callbacks in order and surface late rejection", async () => {
  let emit;
  const seen = [];
  const agent = {
    timeline:{subscribe(fn){emit=fn;return {ready:Promise.resolve(),release(){}};}},
    run(){emit(1);emit(2);return {status:"idle"};}
  };
  await assert.rejects(observeTurn(agent,"",async n=>{
    if(n===1) await new Promise(resolve=>setTimeout(resolve,10));
    seen.push(n);
    if(n===2) throw Error("delivery failed");
  }),/delivery failed/);
  assert.deepEqual(seen,[1,2]);
});

test("only connect to the expected local endpoint with the pinned version", () => {
  const listen = "127.0.0.1:2345";
  const status = {listen, serverId:"test", daemonVersion:"0.22.3"};
  const create = config => config.url;
  assert.equal(localClient(status, listen, "password", create), "ws://127.0.0.1:2345/ws");
  for (const patch of [{listen:"127.0.0.1:2346"}, {serverId:null}, {daemonVersion:"0.22.2"}, {daemonVersion:"0.22.1"}]) {
    assert.throws(() => localClient({...status,...patch},listen,"password",create));
  }
  for (const host of ["0.0.0.0:2345", "127.0.0.1:1234@remote", "127.0.0.1:99999"]) {
    assert.throws(() => localClient({...status,listen:host},host,"password",create));
  }
  assert.throws(() => localClient(status,listen,"",create));
});

test("missing Codex models fail discovery", async () => {
  await assert.rejects(discoverCodex({providers:{waitForReady(){}, listModels:()=>({models:[]})}}, "."), /No Codex/);
});

test("subscribe before submission and release on completion, timeout or disconnect without retry", async () => {
  for (const status of ["idle","permission","timeout","error","offline"]) {
    const actions = [];
    const agent = {
      timeline:{subscribe:() => ({
        ready:Promise.resolve().then(()=>actions.push("ready")),
        release:()=>actions.push("release")
      })},
      run:async () => {
        actions.push("run");
        if (status === "offline") throw Error("offline");
        return {status,lastMessage:"ok"};
      }
    };
    const turn = observeTurn(agent,"test",()=>{});
    if (status === "idle") assert.equal(await turn,"ok");
    else await assert.rejects(turn);
    assert.deepEqual(actions,["ready","run","release"]);
  }
});
