import assert from "node:assert/strict";
import test from "node:test";
import {
  claimTerminalSession,
  handoffTerminalSession,
  registerTerminalSession,
  releaseTerminalSession,
} from "./terminal-session.ts";

function fakeSession() {
  return {
    disposed: 0,
    adoptedCount: 0,
    dispose() {
      this.disposed += 1;
    },
    adopt() {
      this.adoptedCount += 1;
    },
  };
}

test("untransferred sessions dispose synchronously on release", () => {
  const session = fakeSession();
  registerTerminalSession("term-1", session, false);
  releaseTerminalSession("term-1", session, true);
  assert.equal(session.disposed, 1);
  assert.equal(claimTerminalSession("term-1"), null);
});

test("handoff transfers live session across keys without disposing on old unmount", () => {
  const session = fakeSession();
  registerTerminalSession("term-2", session, false);
  assert.equal(handoffTerminalSession("term-2", "t0000000000000002"), true);
  // Old panel TerminalView unmounts: must not dispose.
  releaseTerminalSession("term-2", session, false);
  assert.equal(session.disposed, 0);

  // New editor TerminalView claims it.
  const claimed = claimTerminalSession("t0000000000000002");
  assert.equal(claimed, session);
  assert.equal(claimTerminalSession("t0000000000000002"), null);

  // Closing the editor tab later disposes synchronously when no longer in store.
  releaseTerminalSession("t0000000000000002", session, false);
  assert.equal(session.disposed, 1);
});

test("adopted sessions survive StrictMode unmount/remount while still in store", async (t) => {
  const win = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  const previousWindow = globalThis.window;
  globalThis.window = win;
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });

  const session = fakeSession();
  registerTerminalSession("term-3", session, false);
  assert.equal(handoffTerminalSession("term-3", "t0000000000000003"), true);
  assert.equal(claimTerminalSession("t0000000000000003"), session);

  // StrictMode pass 1 cleanup while tab still exists in store.
  releaseTerminalSession("t0000000000000003", session, true);
  assert.equal(session.disposed, 0);

  // StrictMode pass 2 synchronously re-claims before next tick.
  assert.equal(claimTerminalSession("t0000000000000003"), session);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(session.disposed, 0);

  // Real unmount while still in store (e.g. app teardown) disposes on next tick.
  releaseTerminalSession("t0000000000000003", session, true);
  assert.equal(session.disposed, 0);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(session.disposed, 1);
});

test("handoff on an already pending key preserves the pending session when keys match", () => {
  const session = fakeSession();
  registerTerminalSession("term-4", session, false);
  assert.equal(handoffTerminalSession("term-4", "t0000000000000004"), true);
  assert.equal(handoffTerminalSession("t0000000000000004", "t0000000000000004"), true);
  assert.equal(claimTerminalSession("t0000000000000004"), session);
  releaseTerminalSession("t0000000000000004", session, false);
  assert.equal(session.disposed, 1);
});
