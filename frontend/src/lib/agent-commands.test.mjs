import test from "node:test";
import assert from "node:assert/strict";
import { commandClipboard, commandDetails, commandDirectory, commandKey, commandResult, commandText, formatCommandPreview, isCommand, mergeCommandDetails, selectCommand } from "./agent-commands.ts";

test("command previews separate PowerShell statements without changing the clipboard", () => {
  const read = "((Get-Content -LiteralPath 'a;b.rs' -Raw -Encoding UTF8) -split '\\n')[39..112]";
  const next = 'Write-Output "a;b";\nforeach ($x in $xs) { echo $x; echo done }';
  const command = read + "; " + next;
  assert.equal(formatCommandPreview(command), read + ";\n" + next);
  assert.equal(commandClipboard([{ tool: { ...tool, rawInput: { command } } }], false), command);
});
import { useCommands } from "./stores/commands.ts";
import { commandStatus, commandStatusLabel, matchesCommandApproval, uniqueApproval, matchesLiveRun, isRunTask } from "./agent-commands.ts";

test("only stop the same live task, even across app restarts", () => {
  const row = { startedAt: 100, endedAt: 200 };
  const run = { running: true, stopped: false, generation: 7, startedAtMs: 150 };
  assert.equal(isRunTask({ ...tool, title: "mcp__tasks__run_task" }), true);
  assert.equal(isRunTask(tool), false);
  assert.equal(matchesLiveRun(row, 7, run), true);
  assert.equal(matchesLiveRun(row, 8, run), false);
  for (const change of [{ startedAtMs: 300 }, { startedAtMs: 90 }, { running: false }, { stopped: true }]) {
    assert.equal(matchesLiveRun(row, 7, { ...run, ...change }), false);
  }
});

test("denial requires one matching request and one command", () => {
  const row = { key: "a", tool };
  const other = { key: "b", tool: { ...tool, id: "other" } };
  const request = { turnId: tool.turnId, toolCall: { rawInput: tool.rawInput } };
  assert.equal(uniqueApproval(row, [row], [request]), request);
  assert.equal(uniqueApproval(row, [row, other], [request]), null);
  assert.equal(uniqueApproval(row, [row], [request, request]), null);
  request.toolCall.toolCallId = tool.id;
  assert.equal(uniqueApproval(row, [row, other], [request]), request);
});

const owner = { project: "one", agent: "codex", session: "alpha" };
const tool = {
  id: "call", turnId: "turn", toolKind: "execute", status: "in_progress", content: [],
  rawInput: { command: '  echo "a b"\n echo next  ', workdir: "src" },
};
const key = commandKey(owner, tool.turnId, tool.id);
const store = useCommands.getState;

test("command selection toggles and extends ranges in visible order", () => {
  const rows = ["a", "c", "d", "e"].map(key => ({ key }));
  let state = { keys: new Set(), anchor: null };
  const click = (key, shift = false, ctrl = false) => {
    state = selectCommand(rows, state, key, shift, ctrl);
    return rows.filter(row => state.keys.has(row.key)).map(row => row.key);
  };
  assert.deepEqual(click("e"), ["e"]);
  assert.deepEqual(click("c", true), ["c", "d", "e"]);
  assert.deepEqual(click("d", true), ["d", "e"]);
  assert.deepEqual(click("a", false, true), ["a", "d", "e"]);
  assert.deepEqual(click("c", true, true), ["a", "c", "d", "e"]);
  assert.deepEqual(click("d", false, true), ["a", "c", "e"]);
});

test("batch copy preserves multiline commands and includes output only on request", () => {
  const rows = [{ tool: { ...tool, rawOutput: { stdout: "result" } } },
    { tool: { ...tool, title: "mcp.tasks.run_task", rawInput: { name: "TS Check" } } }];
  assert.equal(commandClipboard(rows, false), tool.rawInput.command + "\nRun task TS Check");
  assert.equal(commandClipboard(rows, true), tool.rawInput.command + "\nresult\n\nRun task TS Check");
});

test("running tasks disclose names before output and preserve custom commands and intent", () => {
  const task = { ...tool, title: "mcp.tasks.run_task", rawInput: { name: "TS Check" } };
  assert.equal(commandDetails(task).summary, "Run task TS Check");
  assert.ok(isCommand({ ...task, toolKind: "other" }));
  const args = { name: "Test", command: "node --test", justification: "Verify changes" };
  for (const value of [args, JSON.stringify(args)]) {
    const wrapped = { ...task, title: "mcp__tasks__run_task", rawInput: { arguments: value } };
    assert.deepEqual(commandDetails(wrapped), {
      summary: "Run task Test", command: args.command, purpose: args.justification, args,
    });
  }
  assert.equal(commandDetails({ ...task, rawInput: undefined }).summary, task.title);
  assert.equal(commandDetails({ ...task, title: "mcp.tasks.task_log", rawInput: { name: "Build", runId: 4 } }).summary, "Read task log Build (#4)");
  assert.equal(commandDetails(tool).summary, tool.rawInput.command);
});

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
  assert.equal(commandStatus(store().running[key]), "pending");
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
  store().inspect(key);
  assert.equal(store().selected.tool.rawOutput, "done");
  assert.equal(store().selected.session, owner.session);
  store().inspect(otherKey);
  assert.equal(store().selected.project, second.project);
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

test("approval matches one turn and tool, including terminal tasks without a call ID", () => {
  const request = { turnId: tool.turnId, toolCall: { toolCallId: tool.id, rawInput: tool.rawInput } };
  assert.ok(matchesCommandApproval(tool, request));
  assert.ok(!matchesCommandApproval({ ...tool, id: "another" }, request));
  assert.ok(!matchesCommandApproval({ ...tool, turnId: "another" }, request));
  assert.ok(matchesCommandApproval(tool, { ...request, toolCall: { rawInput: tool.rawInput } }));
  const task = { ...tool, title: "mcp__tasks__run_task", rawInput: { arguments: { name: "Check" } } };
  const approval = { turnId: tool.turnId, source: "task", toolCall: { rawInput: { taskName: "Check" } } };
  assert.ok(matchesCommandApproval(task, approval));
  assert.ok(!matchesCommandApproval({ ...task, rawInput: { name: "Build" } }, approval));
});

test("reconciliation preserves live and approving chats, interrupts orphans and clears only interrupted history", () => {
  store().clearHistory();
  const other = { ...owner, project: "background" };
  const live = { ...tool, turnId: "background-turn" };
  const liveKey = commandKey(other, live.turnId, live.id);
  const doneKey = commandKey(owner, tool.turnId, "done");
  store().update(doneKey, owner, { ...tool, id: "done", status: "completed" });
  store().update(liveKey, other, live);
  store().update(key, owner, tool);
  store().inspect(key);
  const start = store().selected.startedAt;
  store().reconcile(row => row.key === key ? "approval" : "active");
  assert.equal(commandStatusLabel(commandStatus(store().selected)), "Awaiting approval");
  assert.equal(commandStatus(store().running[liveKey]), "in_progress");
  store().update(key, owner, { ...tool, rawOutput: "partial" });
  assert.equal(commandStatus(store().selected), "approval");
  store().reconcile(() => "active");
  assert.equal(commandStatusLabel(commandStatus(store().selected)), "Running");
  assert.equal(store().selected.startedAt, start);
  store().reconcile(row => row.key === key ? null : "active");
  assert.equal(commandStatus(store().selected), "interrupted");
  assert.equal(store().selected.tool.rawOutput, "partial");
  assert.ok(store().selected.endedAt >= start);
  const snapshot = store();
  store().reconcile(() => "active");
  assert.equal(store(), snapshot);
  store().clearInterrupted([liveKey, key, doneKey]);
  assert.equal(store().selected, null);
  assert.deepEqual(Object.keys(store().history), [doneKey]);
  assert.equal(store().running[liveKey].tool, live);
  store().finishTurn(live.turnId);
  store().clearHistory();
});

test("clearing the focused chat's history preserves other chats and their inspected command", () => {
  const other = { ...owner, session: "beta" };
  const otherKey = commandKey(other, tool.turnId, tool.id);
  const done = { ...tool, status: "completed" };
  store().update(key, owner, done);
  store().update(otherKey, other, done);
  store().inspect(otherKey);
  store().clearHistory([key]);
  assert.deepEqual(Object.keys(store().history), [otherKey]);
  assert.equal(store().selected.key, otherKey);
  store().clearHistory([otherKey]);
  assert.equal(store().selected, null);
});

test("history evicts the oldest completion, updates in place and clears independently of live commands", () => {
  store().clearHistory();
  store().update(key, owner, tool);
  const complete = (id, rawOutput) => {
    const k = commandKey(owner, tool.turnId, id);
    store().update(k, owner, { ...tool, id, rawOutput, status: "completed" });
    return k;
  };
  const first = complete("0", "oldest");
  for (let i = 1; i <= 500; i++) complete(String(i), "output");
  const last = complete("500", "updated");
  assert.equal(Object.keys(store().history).length, 500);
  assert.equal(store().history[first], undefined);
  store().inspect(last);
  assert.equal(store().selected.tool.rawOutput, "updated");
  store().clearHistory();
  assert.deepEqual(store().history, {});
  assert.equal(store().selected, null);
  assert.equal(store().running[key].tool, tool);
  store().finishTurn(tool.turnId);
  store().clearHistory();
});
