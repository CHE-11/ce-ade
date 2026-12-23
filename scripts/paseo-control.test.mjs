import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { serveDaemon } from "./paseo-control.mjs";

function fixture() {
  const input = new PassThrough();
  const controller = new AbortController();
  const frames = [];
  const pending = Promise.withResolvers();
  let calls = 0;
  const session = {
    status: () => calls ? "reconnecting" : "connected",
    reconnect() { calls++; return pending.promise; },
  };
  const done = serveDaemon(session, input, frame => frames.push(frame), controller.signal);
  return { input, controller, frames, pending, done, calls: () => calls };
}

test("coalesces reconnects and stops publishing on pipe closure", async () => {
  const f = fixture();
  f.input.write("reconnect\r\nreconnect\n");
  await setImmediate();
  assert.equal(f.calls(), 1);
  assert.deepEqual(f.frames, [{state:"connected"}, {state:"reconnecting"}]);
  f.input.end();
  await f.done;
  f.pending.resolve();
  await setImmediate();
  assert.equal(f.frames.length, 2);
});

test("abort ends an idle lease without another command", async () => {
  const f = fixture();
  f.controller.abort();
  await f.done;
  assert.equal(f.calls(), 0);
});

test("unknown control messages never reach the session", async () => {
  const f = fixture();
  f.input.end("prompt\n");
  await assert.rejects(f.done, /Invalid daemon command/);
  assert.equal(f.calls(), 0);
});
