import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { resolveBoundary } = await import("./markdown-preview-selection.ts");
hooks.deregister();

const TEXT = 3;
globalThis.Node = { TEXT_NODE: TEXT, ELEMENT_NODE: 1, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 };

function text(data) {
  return { nodeType: TEXT, data, textContent: data, childNodes: [] };
}

function element(children) {
  return {
    nodeType: 1,
    childNodes: children,
    textContent: children.map(child => child.textContent).join(""),
  };
}

test("a multi-line selection boundary on a block resolves to the covered text", () => {
  const first = text("Cedar inventory");
  const second = text("36 seedlings");
  const block = element([first, element([second])]);
  assert.deepEqual(resolveBoundary(block, 0, "start"), { node: first, offset: 0 });
  assert.deepEqual(resolveBoundary(block, 1, "end"), { node: first, offset: first.data.length });
  assert.deepEqual(resolveBoundary(block, 2, "end"), { node: second, offset: second.data.length });
  assert.deepEqual(resolveBoundary(second, 4, "start"), { node: second, offset: 4 });
});
