import assert from "node:assert/strict";
import test from "node:test";
import { componentPrompt, describeComponent } from "./component-picker.ts";

test("component context includes the source module without transformed positions or input data", () => {
  const el = {
    localName: "input", id: "agent-search", value: "private", textContent: "private",
    closest() { return this; },
    __reactFiber$test: {
      type: "input",
      _debugStack: { stack: "at Search (http://localhost:1421/src/components/Search.tsx?t=123:42:1)" },
      return: { type: { name: "Search" }, return: { type: { name: "Panel" } } },
    },
  };
  assert.equal(componentPrompt(describeComponent(el)),
    "[ce-ade UI] desktop/frontend/src/components/Search.tsx · Search ← Panel · input#agent-search\n");
});

test("non-React content falls back to the nearest identifiable element", () => {
  const el = { localName: "span", closest: () => ({ id: "editor" }) };
  assert.equal(componentPrompt(describeComponent(el)), "[ce-ade UI] span inside #editor\n");
});
