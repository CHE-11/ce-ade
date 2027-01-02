import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { WORK_MODES, nextWorkMode, isWorkMode, planBuildAction, workModeOf } = await import("./agent-work-modes.ts");
hooks.deregister();

test("Cheap follows Agent and uses its permissions and plan build support", () => {
  assert.equal(nextWorkMode("agent").id, "cheap");
  assert.equal(nextWorkMode("cheap").id, "ask");
  assert.equal(workModeOf("cheap").permission, workModeOf("agent").permission);
  assert.equal(workModeOf("obsolete").id, "agent");
  for (const { id } of WORK_MODES) {
    assert.ok(isWorkMode(id));
    const disabled = id === "ask" || id === "simple" || id === "security-test";
    assert.equal(planBuildAction(id).disabled, disabled);
    if (!disabled) assert.equal(planBuildAction(id).workMode, id);
  }
});

test("Simple cycles like other modes without a workflow directive", () => {
  assert.equal(nextWorkMode("swarm").id, "security-test");
  assert.equal(nextWorkMode("security-test").id, "agent");
  assert.equal(workModeOf("security-test").permission, "read-project-strict");
  assert.equal(nextWorkMode("debug").id, "jev");
  assert.equal(nextWorkMode("jev").id, "simple");
  assert.equal(workModeOf("simple").directive, "");
  assert.equal(workModeOf("simple").permission, null);
});

test("retired Plan resolves to read-only Ask, never a writable fallback", () => {
  assert.equal(isWorkMode("plan"), false);
  assert.deepEqual(workModeOf("plan"), workModeOf("ask"));
  assert.deepEqual(planBuildAction("plan"), planBuildAction("ask"));
});
