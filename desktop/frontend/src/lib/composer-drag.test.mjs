import assert from "node:assert/strict";
import test from "node:test";
import { beginComposerDrag } from "./composer-drag.ts";

test("composer drags use the release target and clean up after cancellation", (t) => {
  const win = new EventTarget();
  const composer = {
    closest: selector => selector === "[data-agent-composer]" ? composer : null,
    setAttribute() { this.over = true; },
    removeAttribute() { this.over = false; },
  };
  globalThis.window = win;
  globalThis.document = { elementFromPoint: x => x > 10 ? composer : null };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const handle = {
    setPointerCapture() { this.captured = true; },
    hasPointerCapture() { return this.captured; },
    releasePointerCapture() { this.captured = false; },
  };
  const drops = [];
  const start = (allowComposer) => beginComposerDrag({ pointerId: 1, clientX: 0, clientY: 0 }, handle, {
    allowComposer, move() {}, stop() {}, drop: (_, target) => drops.push(target),
  });
  const send = (type, clientX, pointerId = 1) => win.dispatchEvent(
    Object.assign(new Event(type), { pointerId, clientX, clientY: 0, key: "Escape" }),
  );
  start();
  send("pointermove", 3);
  send("pointerup", 3);
  assert.deepEqual(drops, []);
  for (const cancel of ["pointercancel", "blur", "keydown"]) {
    start();
    send("pointermove", 20);
    assert.equal(composer.over, true);
    send(cancel, 20);
    send("pointerup", 20);
    assert.equal(composer.over, false);
    assert.equal(handle.captured, false);
    assert.deepEqual(drops, []);
  }
  start();
  send("pointermove", 20);
  send("pointerup", 20, 2);
  send("pointerup", 6);
  start();
  send("pointermove", 6);
  send("pointerup", 20);
  assert.deepEqual(drops, [null, composer]);
  start(false); // Reordering a remote chat must not offer it to a local composer.
  send("pointermove", 20);
  assert.equal(composer.over, false);
  send("pointerup", 20);
  assert.deepEqual(drops, [null, composer, null]);
});
