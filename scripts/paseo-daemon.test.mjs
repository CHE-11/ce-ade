import test from "node:test";
import assert from "node:assert/strict";
import {daemonSession} from "./paseo-daemon.mjs";

function fixture({external=false,timeoutMs=5000,expectedServerId,healthIntervalMs}={}) {
  const log = [];
  const state = {id:"original",failures:0};
  const session = daemonSession({
    timeoutMs,expectedServerId,healthIntervalMs,
    ...external ? {} : {
      launch:async()=>log.push("start"),
      shutdown:async()=>log.push("stop"),
    },
    connect:()=>({serverId:state.id,client:{
      getConnectionState:()=>({status:state.offline ? "disconnected" : "connected"}),
      agents:{ref:()=>({address:{serverId:state.id}})},
      async connect() {
        log.push("connect");
        if (state.stall) return new Promise(()=>{});
        if (state.failures-- > 0) throw Error("private failure details");
      },
      async close(){ log.push("close"); },
    }}),
  });
  return {session,state,log};
}

test("pinned external identity fails before starting a connection",async()=>{
  const {session,log} = fixture({external:true,expectedServerId:"another-server"});
  await assert.rejects(session.acquire(),/unavailable/);
  assert.deepEqual(log,["close"]);
  await session.stop();
});

test("an unhealthy transport cannot be returned as a reusable connection",async()=>{
  const {session,state,log} = fixture();
  const original = await session.acquire();
  state.offline = true;
  await assert.rejects(session.acquire(),/unavailable/);
  assert.equal(session.status(),"unavailable");
  state.offline = false;
  assert.notEqual(await session.acquire(),original);
  assert.equal(log.filter(x=>x==="start").length,1);
  await session.stop();
});

test("background health check detects disconnect and stops polling after shutdown",async()=>{
  const {session,state,log} = fixture({healthIntervalMs:5});
  await session.acquire();
  state.offline = true;
  for (let i=0;i<50 && session.status()!=="unavailable";i++) await new Promise(r=>setTimeout(r,5));
  assert.equal(session.status(),"unavailable");
  await session.stop();
  const count = log.length;
  await new Promise(r=>setTimeout(r,20));
  assert.equal(log.length,count);
});

test("concurrent callers share one managed launch and shutdown",async()=>{
  const {session,log} = fixture();
  const [a,b] = await Promise.all([session.acquire(),session.acquire()]);
  assert.equal(a,b);
  assert.equal(await session.acquire(),a);
  assert.equal(session.status(),"connected");
  await Promise.all([session.stop(),session.stop()]);
  assert.equal(session.status(),"stopped");
  assert.deepEqual(log,["start","connect","close","stop"]);
});

test("external reconnect retries transient failures without taking ownership",async()=>{
  const {session,state,log} = fixture({external:true});
  await session.acquire();
  state.failures = 2;
  await session.reconnect();
  assert.equal(log.filter(x=>x==="connect").length,4);
  state.id = "replacement";
  await assert.rejects(session.reconnect(),/unavailable/);
  assert.equal(session.status(),"unavailable");
  await session.stop();
  assert.ok(!log.includes("stop"));
});

test("reconnect has a retry limit and never exposes provider failures",async()=>{
  const {session,state,log} = fixture();
  await session.acquire();
  state.failures = 10;
  await assert.rejects(session.reconnect(),{message:"Paseo connection unavailable"});
  assert.equal(log.filter(x=>x==="connect").length,4);
  await session.stop();
  assert.equal(log.at(-1),"stop");
});

test("stalled handshake times out and allows shutdown",async()=>{
  const {session,state,log} = fixture({timeoutMs:20});
  state.stall = true;
  await assert.rejects(session.acquire(),/interrupted/);
  await session.stop();
  assert.deepEqual(log,["start","connect","close","stop"]);
});
