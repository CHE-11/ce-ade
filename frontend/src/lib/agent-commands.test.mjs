import test from "node:test";
import assert from "node:assert/strict";
import { commandDirectory, commandKey, commandResult, commandText, isCommand, mergeCommandDetails } from "./agent-commands.ts";
import { useCommands } from "./stores/commands.ts";

const owner = { project: "one", agent: "codex", session: "alpha" };
const tool = {
  id: "call", turnId: "turn", toolKind: "execute", status: "in_progress", content: [],
  rawInput: { command: '  echo "a b"\n echo next  ', workdir: "src" },
};
const key = commandKey(owner, tool.turnId, tool.id);
const store = useCommands.getState;

test("command identification preserves shell formatting and excludes unrelated tools", () => {
  assert.equal(commandText(tool.rawInput), tool.rawInput.command);
  assert.equal(commandDirectory(tool), "src");
  assert.equal(commandText({ cmd: "pwd" }), "pwd");
  assert.ok(isCommand({ toolKind: "execute" }));
  assert.ok(isCommand({ ...tool, toolKind: "other" }));
  for (const toolKind of ["read", "search", "edit", "fetch"]) assert.ok(!isCommand({ ...tool, toolKind }));
  assert.ok(!isCommand({ toolKind: "other" }));
});

test("a partial final update preserves the command and live output", () => {
  const final = mergeCommandDetails({ ...tool, rawOutput: { stdout: "live" } },
    { ...tool, status: "completed", rawInput: { cwd: "src" }, rawOutput: { exitCode: 0 } });
  assert.equal(commandText(final.rawInput), tool.rawInput.command);
  assert.deepEqual(commandResult(final), { output: "live", exitCode: 0 });
});

test("combined output, failures and exit codes", () => {
  const stdout = "x".repeat(100000);
  const content = [{ type: "content", content: { text: stdout } }];
  assert.deepEqual(commandResult({ ...tool, content, rawOutput: { stdout, stderr: "err", exit_code: 1 } }),
    { output: stdout + "\nerr", exitCode: 1 });
  assert.deepEqual(commandResult({ ...tool, rawOutput: { error: { message: "failed" }, code: 0 } }),
    { output: "failed", exitCode: 0 });
  assert.equal(commandResult(tool).output, "");
});

test("pending, concurrent chats, repeated updates, final viewer and interruption", () => {
  const second = { ...owner, project: "two", session: "beta" };
  const other = { ...tool, turnId: "other" };
  const otherKey = commandKey(second, other.turnId, other.id);
  assert.notEqual(commandKey(second, tool.turnId, tool.id), key);
  store().update(key, owner, { ...tool, status: "pending" });
  assert.deepEqual(store().running, {});
  store().update(key, owner, tool);
  store().update(otherKey, second, other);
  store().inspect(key);
  const start = store().selected.startedAt;
  store().update(key, owner, { ...tool, rawOutput: "live" });
  assert.equal(Object.keys(store().running).length, 2);
  assert.equal(store().selected.startedAt, start);
  assert.equal(store().selected.tool.rawOutput, "live");
  store().update(key, owner, { ...tool, rawOutput: "done", status: "completed" });
  store().finishTurn(tool.turnId);
  assert.deepEqual(Object.keys(store().running), [otherKey]);
  assert.equal(store().selected.tool.rawOutput, "done");
  store().inspect(otherKey);
  store().finishTurn(other.turnId);
  assert.equal(store().selected.tool.status, "interrupted");
  assert.deepEqual(store().running, {});
  store().inspect(null);
  assert.equal(store().selected, null);
  for (const status of ["failed", "cancelled", "interrupted"]) {
    store().update(key, owner, tool);
    store().update(key, owner, { ...tool, status });
    assert.deepEqual(store().running, {});
  }
});
