import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { filterRuntimeLogs } from "./agent/runtime-logs.ts";
import { chatRuntimeOf, RUNTIME_LABELS } from "./agent-models.ts";

const paseo = { turnId: "turn", runtime: "paseo", stream: "sent", line: "stdin\nExplain acpx" };
const acpx = { turnId: "turn", runtime: "acpx", stream: "stderr", line: "Paseo unavailable" };
const command = { turnId: "acpx-1", runtime: "acpx", stream: "ce-ade", line: "exit 1" };

test("runtime filtering and Clear use the emitter, including for mixed turns and unlabelled errors", () => {
  const logs = { turn: [paseo, acpx], "acpx-1": [command] };
  assert.deepEqual(filterRuntimeLogs(logs, "paseo", "show"), { turn: [paseo] });
  const kept = filterRuntimeLogs(logs, "paseo", "clear");
  assert.deepEqual(kept, { turn: [acpx], "acpx-1": [command] });
  assert.equal(kept["acpx-1"], logs["acpx-1"]);
  assert.deepEqual(filterRuntimeLogs(logs, "acpx", "clear"), { turn: [paseo] });
  assert.deepEqual(filterRuntimeLogs(kept, "acpx", "clear"), {});
  assert.deepEqual(logs.turn, [paseo, acpx]);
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
  assert.equal(chatRuntimeOf("chat-1", "claude", "paseo"), "daemon");
  assert.equal(chatRuntimeOf("paseo-1", "claude", "paseo"), "paseo");
  assert.equal(chatRuntimeOf("0199", "claude", "paseo"), "acpx");
  assert.equal(chatRuntimeOf(null, "claude", "daemon"), "daemon");
  assert.equal(chatRuntimeOf(null, "claude", "paseo"), "paseo");
  assert.equal(chatRuntimeOf(null, "codex", "paseo"), "paseo");
  assert.equal(chatRuntimeOf(null, "codex", "daemon"), "daemon");
  assert.equal(chatRuntimeOf(null, "copilot", "daemon"), "daemon");
  assert.equal(chatRuntimeOf(null, "opencode", "daemon"), "daemon");
  assert.equal(chatRuntimeOf(null, "pi", "daemon"), "daemon");
  assert.equal(chatRuntimeOf(null, "gemini", "paseo"), "acpx");
});

test("Logs has nine accessible tabs with keyboard navigation and scoped runtime actions", async () => {
  const buttons = new Map();
  let focused;
  const layout = { logsTab: "completion", update: patch => Object.assign(layout, patch) };
  const agents = { logs: { turn: [paseo, acpx] }, clearLogs(runtime) {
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
    ["Completion", "Focus", "Tree Name Logs", "ce-ade", "ce-ade Test", "Paseo", "Sessions", "Usage", "Processes"]);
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
  assert.match(key("ArrowRight", "daemon"), /ce-ade activity and errors/);
  assert.match(key("ArrowRight", "daemonTest"), /Daemon tester for repo/);
  const fromPaseo = key("ArrowRight", "paseo");
  assert.match(fromPaseo, /Explain acpx/);
  assert.doesNotMatch(fromPaseo, /Paseo unavailable/);
  buttons.get("paseo-log-clear").onClick();
  assert.match(render(), /Paseo activity and errors/);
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
