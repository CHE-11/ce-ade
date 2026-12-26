import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { filterRuntimeLogs } from "./agent/runtime-logs.ts";
import { chatRuntimeOf, RUNTIME_LABELS } from "./agent-models.ts";

const daemon = { turnId: "turn", runtime: "daemon", stream: "sent", line: "stdin\nExplain the change" };
const stderr = { turnId: "turn", runtime: "daemon", stream: "stderr", line: "Daemon unavailable" };
const command = { turnId: "turn-2", runtime: "daemon", stream: "ce-ade", line: "exit 1" };

test("runtime filtering and Clear use the emitter, including for mixed turns and unlabelled errors", () => {
  const logs = { turn: [daemon, stderr], "turn-2": [command] };
  assert.deepEqual(filterRuntimeLogs(logs, "daemon", "show"), logs);
  const kept = filterRuntimeLogs(logs, "daemon", "clear");
  assert.deepEqual(kept, {});
  assert.deepEqual(logs.turn, [daemon, stderr]);
});

async function load(name, imports) {
  const fileName = name + ".tsx";
  const source = await readFile(new URL("../components/Panels/LogsPanel/" + fileName, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { fileName, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  new Function("require", "exports", "document", js)(key => imports[key], exports, imports.document);
  return exports;
}

test("a chat names what runs it", () => {
  assert.equal(chatRuntimeOf("chat-1", "claude"), "daemon");
  assert.equal(chatRuntimeOf("0199", "claude"), "daemon");
  assert.equal(chatRuntimeOf(null, "claude"), "daemon");
  assert.equal(chatRuntimeOf(null, "codex"), "daemon");
  assert.equal(chatRuntimeOf(null, "copilot"), "daemon");
  assert.equal(chatRuntimeOf(null, "opencode"), "daemon");
  assert.equal(chatRuntimeOf(null, "pi"), "daemon");
  assert.equal(chatRuntimeOf(null, "gemini"), "daemon");
});

test("Logs has eight accessible tabs with keyboard navigation and scoped runtime actions", async () => {
  const buttons = new Map();
  let focused;
  const layout = { logsTab: "completion", update: patch => Object.assign(layout, patch) };
  const agents = { logs: { turn: [daemon, stderr] }, clearLogs(runtime) {
    this.logs = filterRuntimeLogs(this.logs, runtime, "clear");
  } };
  const store = state => Object.assign(selector => selector(state), { getState: () => state });
  const imports = {
    react: React, "react/jsx-runtime": { ...jsx, jsx(type, props, key) {
      if (type === "button") buttons.set(props.id, props);
      return jsx.jsx(type, props, key);
    } },
    "lucide-react": { Logs: () => null },
    "../../../lib/stores/layout": { useLayout: store(layout) },
    "../../../lib/stores/agents": { useAgents: store(agents) },
    "../../../lib/agent/runtime-logs": { filterRuntimeLogs },
    "../../../lib/agent-models": { RUNTIME_LABELS },
    "../../../lib/cn": { cn: () => "" },
    "../../../lib/tree": { domId: (prefix, id) => prefix + "-" + id },
    "../../../lib/usage": { useUsage: visible => ({ visible }) },
    "./UsagePanelView": { UsagePanelView: ({ state, showProcesses }) => state.visible ? (showProcesses ? "Process list" : "CPU history") : "Inactive" },
    "./CompletionLogPanelView": { CompletionLogPanelView: ({ project }) => "Suggestions for " + project },
    "./DaemonTestPanelView": { DaemonTestPanelView: ({ project }) => "Daemon tester for " + project },
    "./SessionsPanelView": { SessionsPanelView: ({ project }) => "Sessions for " + project },
    "./FocusLogPanelView": { FocusLogPanelView: () => "Focus requests" },
    "./WorktreeLogPanelView": { WorktreeLogPanelView: () => "Name requests" },
    document: { getElementById: id => ({ focus() { focused = id; } }) },
  };
  imports["./AgentLogPanelView"] = await load("AgentLogPanelView", imports);
  const { LogsPanel } = await load("LogsPanel", imports);
  function render(instance) {
    buttons.clear();
    return renderToStaticMarkup(React.createElement(LogsPanel, { project: "repo", instance }));
  }
  const first = render();
  assert.match(first, /Suggestions for repo/);
  assert.deepEqual([...buttons.values()].filter(b => b.role === "tab").map(b => b.children),
    ["Completion", "Focus", "Tree Name Logs", "ce-ade", "ce-ade Test", "Sessions", "Usage", "Processes"]);
  assert.equal((first.match(/aria-selected="true"/g) ?? []).length, 1);
  buttons.get("logs-tab-focus").onClick();
  assert.match(render(), /Focus requests/);
  function key(key, expected) {
    buttons.get("logs-tab-" + layout.logsTab).onKeyDown({ key, preventDefault() {} });
    assert.equal(focused, "logs-tab-" + expected);
    const html = render();
    assert.equal(buttons.get(focused).tabIndex, 0);
    return html;
  }
  assert.match(key("ArrowRight", "worktree"), /Name requests/);
  const fromDaemon = key("ArrowRight", "daemon");
  assert.match(fromDaemon, /Explain the change/);
  assert.match(fromDaemon, /Daemon unavailable/);
  buttons.get("daemon-log-clear").onClick();
  assert.match(render(), /ce-ade activity and errors/);
  assert.match(key("ArrowRight", "daemonTest"), /Daemon tester for repo/);
  assert.match(key("ArrowRight", "sessions"), /Sessions for repo/);
  assert.match(key("ArrowRight", "usage"), /CPU history/);
  assert.match(key("End", "processes"), /Process list/);
  key("ArrowRight", "completion");
  key("ArrowLeft", "processes");
  key("Home", "completion");
  assert.match(render("editor"), /id="editor-logs-tab-completion"/);
  buttons.get("editor-logs-tab-daemonTest").onClick();
  assert.equal(layout.logsTab, "completion");
});
