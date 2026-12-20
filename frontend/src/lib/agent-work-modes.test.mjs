import test from "node:test";
import assert from "node:assert/strict";
import { WORK_MODES, nextWorkMode, isWorkMode, planBuildAction, workModeOf } from "./agent-work-modes.ts";

test("Cheap follows Agent and uses its permissions and plan build support", () => {
  assert.equal(nextWorkMode("agent").id, "cheap");
  assert.equal(nextWorkMode("cheap").id, "ask");
  assert.equal(workModeOf("cheap").permission, workModeOf("agent").permission);
  assert.equal(workModeOf("obsolete").id, "agent");
  for (const { id } of WORK_MODES) {
    assert.ok(isWorkMode(id));
    const disabled = id === "ask" || id === "simple";
    assert.equal(planBuildAction(id).disabled, disabled);
    if (!disabled) assert.equal(planBuildAction(id).workMode, id === "plan" ? "agent" : id);
  }
});

test("Simple cycles like other modes without a workflow directive", () => {
  assert.equal(nextWorkMode("debug").id, "simple");
  assert.equal(workModeOf("simple").directive, "");
  assert.equal(workModeOf("simple").permission, null);
});

test("Build in Plan mode advertises the same action as Agent", () => {
  assert.deepEqual(planBuildAction("plan"), planBuildAction("agent"));
});
