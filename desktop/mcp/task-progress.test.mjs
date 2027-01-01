import assert from "node:assert/strict";
import { test } from "node:test";
import { taskProgressFrom } from "../frontend/src/lib/agent-task-progress.ts";

test("reads a still-running task from nested MCP output", () => {
  const payload = { name: "Typescript Check", runId: 12, state: "running", exitCode: null };
  const task = taskProgressFrom({ content: [{ type: "text", text: JSON.stringify(payload) }] });
  assert.equal(task?.runId, 12);
  assert.equal(task?.state, "running");
  assert.equal(task?.exitCode, null);
});

test("preserves a failed exit and final diagnostic output", () => {
  const task = taskProgressFrom({ name: "Check", runId: 12, state: "failed", exitCode: 2, error: "Failed", log: ["TS2322", 7] });
  assert.equal(task?.exitCode, 2);
  assert.deepEqual(task?.log, ["TS2322"]);
});

test("does not mistake an ordinary tool response for a tracked task", () => {
  assert.equal(taskProgressFrom({ name: "Check", running: false, exitCode: null }), null);
  assert.equal(taskProgressFrom("not JSON"), null);
  assert.equal(taskProgressFrom({ name: "Check", state: "completed" }), null);
});
