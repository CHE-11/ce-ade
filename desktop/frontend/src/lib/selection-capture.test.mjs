import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { desktopContext, pageContext, cropBounds } from "./selection-capture.ts";

function armPicker(full = false) {
  const handlers = new Map();
  let captured;
  let overlay;
  const input = {
    id: "email", tagName: "INPUT", value: "private", outerHTML: "<input value='private'>",
    parentElement: { tagName: "FORM" }, matches: () => true, getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 4, top: 5, width: 90, height: 20 }),
  };
  const document = {
    documentElement: {
      style: {}, appendChild(element) { overlay = element; },
      setPointerCapture(id) { captured = id; },
      hasPointerCapture(id) { return id === captured; },
      releasePointerCapture() { captured = null; },
    },
    createElement: () => ({ style: {}, appendChild(child) { this.child = child; }, contains: () => false, remove() {} }),
    elementFromPoint: () => input,
    addEventListener: (name, fn) => handlers.set(name, fn),
    removeEventListener: name => handlers.delete(name),
  };
  const source = readFileSync(new URL("../../../src-tauri/src/browser_page.js", import.meta.url), "utf8");
  const selected = runInNewContext(source + `\nceAdePick(${!full})`, {
    document, location: { href: "https://example.org/" }, window: { innerWidth: 900, innerHeight: 600 },
    getComputedStyle: () => ({ display: "flex" }),
  });
  const fire = (name, clientX, clientY) => handlers.get(name)({
    button: 0, pointerId: 1, clientX, clientY, preventDefault() {}, stopPropagation() {},
  });
  return { handlers, selected, overlay, fire, captured: () => captured };
}

test("the injected picker returns DOM ancestry and styles and releases event listeners", async () => {
  const { handlers, selected, fire } = armPicker();
  fire("pointerdown", 10, 10);
  fire("click", 11, 12);
  const result = await selected;
  assert.equal(result.crop, undefined);
  assert.equal(result.selector, "#email");
  assert.equal(result.tree.join("/"), "input#email/form");
  assert.equal(result.styles.display, "flex");
  assert.equal(result.rect.width, 90);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(handlers.size, 0);
});

test("browser drag preview matches the final crop and keeps the original control", async () => {
  const { fire, selected, overlay, captured, handlers } = armPicker();
  fire("pointerdown", 80, 21);
  fire("pointermove", -4, 9);
  assert.equal(overlay.style.left, "0px");
  assert.equal(overlay.style.width, "80px");
  assert.match(overlay.child.textContent, /80 × 12/);
  fire("click", -4, 9);
  const result = await selected;
  assert.equal(result.rect.width, 90);
  assert.deepEqual({ ...result.crop }, { x: 0, y: 9, width: 80, height: 12 });
  assert.equal(captured(), null);
  assert.equal(handlers.size, 0);
  const { capture } = pageContext({ ...result, image: "png" });
  assert.deepEqual(cropBounds(capture, 1800, 1200, false), { x: 0, y: 18, width: 160, height: 24 });
});

test("cancel releases pointer capture and a full viewport selection ignores drags", async () => {
  const cancelled = armPicker();
  cancelled.fire("pointerdown", 80, 21);
  cancelled.fire("pointercancel");
  assert.equal((await cancelled.selected).cancelled, true);
  assert.equal(cancelled.captured(), null);
  assert.equal(cancelled.handlers.size, 0);
  const full = armPicker(true);
  full.fire("pointerdown", 80, 21);
  full.fire("click", 8, 3);
  assert.equal((await full.selected).crop, undefined);
});

const pick = {
  x: -775, y: 150, rect: { x: -800, y: 130, width: 80, height: 40 },
  crop: { x: -800, y: 130, width: 80, height: 40 },
  tree: [{ role: "Button" }, { role: "Window" }],
  capture: { process: "editor", title: "Test", image: "private-png", originX: -1000, originY: 100, windowWidth: 1000, windowHeight: 500 },
};

test("map negative monitor offsets and scaled window shots, keeping PNG out of text", () => {
  const { capture, text } = desktopContext(pick);
  assert.deepEqual(cropBounds(capture, 500, 250, false), { x: 100, y: 15, width: 40, height: 20 });
  assert.deepEqual(cropBounds(capture, 500, 250, true), { x: 0, y: 0, width: 500, height: 250 });
  assert.doesNotMatch(text, /private-png/);
  assert.match(text, /Window.*Button/);
});

test("use the previewed drag even when accessibility supplies different bounds", () => {
  const crop = { x: -935, y: 100, width: 320, height: 150 };
  const { capture, text } = desktopContext({ ...pick, crop });
  assert.deepEqual(cropBounds(capture, 1000, 500, false), { x: 65, y: 0, width: 320, height: 150 });
  assert.match(text, /"elementBounds":\{"x":-800/);
});

test("clip a browser selection to the viewport and omit raw form data and query strings", () => {
  const { capture, context } = pageContext({
    url: "https://example.org/doc?secret=123#secret", html: "<input value='secret'>", text: "secret",
    viewport: { width: 400, height: 300 }, rect: { x: -5, y: 4, width: 25, height: 30 },
    tree: ["input", "form"], styles: { display: "block" }, image: "private-png",
  });
  assert.deepEqual(cropBounds(capture, 800, 600, false), { x: 0, y: 8, width: 40, height: 60 });
  assert.doesNotMatch(JSON.stringify(context), /secret|private-png/);
  assert.match(context.text, /form.*input.*block/);
  assert.throws(() => cropBounds({ ...capture, rect: undefined }, 800, 600, false));
});
