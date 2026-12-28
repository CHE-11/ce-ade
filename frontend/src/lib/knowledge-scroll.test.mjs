import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name === "./observe-resize" ? name + ".ts" : name, context);
  },
});
const { syncKnowledgeScroll } = await import("./knowledge-scroll.ts");
hooks.deregister();

function panes(t, sourceTop = 0, readingTop = 0) {
  const events = new Map();
  const listen = name => fn => {
    events.set(name, fn);
    return { dispose: () => events.delete(name) };
  };
  const frames = new Map();
  let resize;
  let id = 0;
  globalThis.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
  globalThis.cancelAnimationFrame = key => frames.delete(key);
  globalThis.ResizeObserver = class {
    constructor(fn) { resize = fn; }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const source = {
    top: sourceTop, writes: 0,
    getLayoutInfo: () => ({ height: 400 }),
    getScrollHeight: () => 1400,
    getScrollTop: () => source.top,
    setScrollTop(value) {
      source.writes++;
      source.top = Math.round(value);
      events.get("source")?.({ scrollTopChanged: true });
    },
    getModel: () => ({ getLineCount: () => 70 }),
    getTopForLineNumber: line => (line - 1) * 20,
    onDidScrollChange: listen("source"),
    onDidChangeModelContent: listen("edit"),
    onDidLayoutChange: listen("layout"),
    onDidContentSizeChange: listen("size"),
  };
  const doc = { dataset: { offset: "4" } };
  const reading = {
    scrollTop: readingTop, scrollHeight: 2400, clientHeight: 400, firstElementChild: doc,
    getBoundingClientRect: () => ({ top: 50 }),
    querySelectorAll: () => reading.blocks,
    addEventListener: (_, fn) => events.set("reading", fn),
    removeEventListener: (_, fn) => { if (fn === events.get("reading")) events.delete("reading"); },
    scroll(top) { reading.scrollTop = top; events.get("reading")?.(); },
  };
  function block(line, top, height = 30, owner = doc) {
    return {
      dataset: { mdStart: String(line) }, offsetHeight: height,
      closest: selector => selector === "[data-offset]" ? doc : owner,
      getBoundingClientRect: () => ({ top: 50 + top - reading.scrollTop }),
    };
  }
  // Four lines of frontmatter put body line 17 at source y=400.
  reading.blocks = [block(2, 30, 0), block(5, 60, 30, {}), block(17, 1200)];
  const dispose = syncKnowledgeScroll(source, reading);
  t.after(() => {
    dispose();
    delete globalThis.ResizeObserver;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  function flush() {
    while (frames.size) {
      const [key, fn] = frames.entries().next().value;
      frames.delete(key);
      fn();
    }
  }
  return { source, reading, events, frames, flush, dispose, resize: () => resize([{ target: doc }]) };
}

test("split scroll follows visible note blocks in both directions without a scroll echo", t => {
  const { source, reading, events } = panes(t, 200);
  assert.equal(reading.scrollTop, 600);
  events.get("reading")();
  assert.equal(source.writes, 0);
  reading.scroll(1600);
  assert.equal(source.top, 700);
  reading.scroll(601);
  assert.equal(source.top, 200);
  assert.equal(reading.scrollTop, 601);
  source.setScrollTop(1000);
  assert.equal(reading.scrollTop, 2000);
  reading.scroll(0);
  assert.equal(source.top, 0);
});

test("split scroll preserves reading position, remeasures after reflow and releases pending work", t => {
  const { source, reading, events, frames, flush, dispose, resize } = panes(t, 0, 1200);
  assert.equal(source.top, 400);
  reading.blocks = [];
  reading.scrollHeight = 4400;
  resize();
  flush();
  assert.equal(source.top, 300);
  reading.scroll(2000);
  assert.equal(source.top, 500);
  reading.scrollHeight = reading.clientHeight;
  events.get("layout")();
  flush();
  reading.scroll(0);
  assert.equal(source.top, 500);
  events.get("size")();
  dispose();
  assert.equal(frames.size, 0);
  assert.equal(events.size, 0);
});
