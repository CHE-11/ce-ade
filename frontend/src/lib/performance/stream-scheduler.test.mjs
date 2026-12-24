import assert from "node:assert/strict";
import test from "node:test";
import { streamScheduler } from "../agent/stream-scheduler.ts";

function setup(t) {
  const frames = new Set(), timers = new Set(), batches = [];
  globalThis.window = {
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame(fn) { frames.delete(fn); },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  t.after(() => { delete globalThis.window; });
  const streams = streamScheduler((events, logs) => batches.push({events,logs}));
  return { streams, frames, timers, batches };
}

test("first text flushes its own FIFO immediately and subsequent text batches", t => {
  const {streams, frames, batches} = setup(t);
  const send = text => streams.push({turnId:"a", message:{params:{update:{
    sessionUpdate:"agent_message_chunk", content:{text}
  }}}});
  streams.push({turnId:"b", message:{}});
  send("");
  assert.equal(batches.length, 0);
  send("first");
  assert.deepEqual(batches[0].events.map(e => e.turnId), ["a", "a"]);
  send("second");
  assert.equal(batches.length, 1);
  [...frames][0]();
  assert.deepEqual(batches[1].events.map(e => e.turnId), ["b", "a"]);
});

test("completion and approval flush only their own turn before the next frame", t => {
  const {streams, frames, timers, batches} = setup(t);
  streams.push({turnId:"a", message:{}});
  streams.push({turnId:"b", message:{}});
  streams.push({turnId:"a", stream:"stderr", line:"error"});
  streams.push({turnId:"c", message:{method:"session/request_permission"}});
  assert.equal(batches[0].events[0].turnId, "c");
  streams.flush("a");
  assert.equal(batches[1].events.length, 1);
  assert.equal(batches[1].logs[0].line, "error");
  assert.equal(frames.size, 1);
  assert.equal(timers.size, 1);
  [...timers][0]();
  assert.equal(batches[2].events[0].turnId, "b");
  assert.equal(frames.size + timers.size, 0);
});

test("continuous bursts stay ordered, share frames fairly and flush once at teardown", t => {
  const {streams, frames, timers, batches} = setup(t);
  const push = i => streams.push({turnId:"busy", message:{id:i}});
  for (let i = 0; i < 400; i++) push(i);
  streams.push({turnId:"quiet",message:{}});
  [...frames][0]();
  assert.equal(batches[0].events[64].turnId, "quiet");
  assert.equal(batches[0].events.length, 256);
  for (let i = 400; i < 10000; i++) push(i);
  streams.dispose();
  streams.dispose();
  push(10000);
  const ids = batches.flatMap(b => b.events).filter(e => e.turnId === "busy").map(e => e.message.id);
  assert.deepEqual(ids, Array.from({length:10000}, (_,i) => i));
  assert.equal(frames.size + timers.size, 0);
});
