import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { closeAgentSession, newAgentSession, sendAgentPrompt } from "../src/lib/agent-client";
import { startTaskPump } from "../src/lib/stores/tasks";
import { useTerminals } from "../src/lib/stores/terminals";
import { openTerminal, writeTerminal } from "../src/lib/workbench-client";
import { Terminal } from "@xterm/xterm";
import { startTerminalOutput, subscribeTerminalOutput } from "../src/lib/terminal-output";

// An unmounted xterm still needs to answer ConPTY cursor queries.
async function main() {
  const here = { target: getCurrentWindow().label };
  await startTerminalOutput();
  const opened = new Set<number>();
  const screens = new Map<number, Terminal>();
  useTerminals.subscribe(({ terminals }) => {
    for (const tab of terminals) {
      const runId = tab.taskRunId;
      if (!runId || opened.has(runId)) continue;
      opened.add(runId);
      const owner = { project: tab.project, name: tab.task, runId };
      void openTerminal(tab.cwd, 24, 100, null, tab.command, tab.env, owner)
        .then(info => {
          const screen = new Terminal({ rows: 24, cols: 100 });
          screens.set(runId, screen);
          screen.onData(data => { void writeTerminal(info.id, data); });
          subscribeTerminalOutput(info.id, bytes => screen.write(bytes), { visible: false, processHidden: true });
          useTerminals.getState().opened(tab.key, info.id, info.shell);
        })
        .catch(error => { document.title = "Failed " + String(error); });
    }
  });
  startTaskPump();
  await listen<number>("fixture-read", ({ payload }) => {
    const screen = screens.get(payload);
    if (!screen) return;
    screen.write("", () => {
      const buffer = screen.buffer.active;
      const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true));
      void emit("fixture-output", lines.join("\n"));
    });
  }, here);
  let selectedProject = "";
  await listen<number>("fixture-switch", ({ payload }) => {
    const state = useTerminals.getState();
    const tab = state.terminals.find(item => item.taskRunId === payload);
    if (tab) {
      selectedProject = tab.project;
      state.activate(tab.project, tab.key);
    }
    void emit("fixture-selected", Boolean(tab));
  }, here);
  await listen("fixture-check-selection", () => {
    const { terminals, active } = useTerminals.getState();
    void emit("fixture-active", terminals.find(item => item.key === active[selectedProject])?.taskRunId ?? null);
  }, here);
  await listen("fixture-query", () => {
    const { terminals } = useTerminals.getState();
    void emit("fixture-tabs", terminals.map(tab => tab.taskRunId));
  }, here);
  await listen<string>("fixture-chat", async ({ payload: project }) => {
    const session = "task-check-" + crypto.randomUUID();
    const agent = "codex";
    try {
      const record = await newAgentSession(project, agent, session);
      try {
        const result = await sendAgentPrompt({
          agent, project, session, recordId: record.recordId, turnId: "turn-" + crypto.randomUUID(),
          permissionMode: "read-project-ask", policyJson: "", policyOverride: null, alwaysAsk: [],
          model: null, thinking: null, timeoutSecs: 120, attachments: [], workMode: "agent",
          prompt: "This disposable test project has two unneeded task terminals. Use only the Tasks MCP. " +
            "Inspect task_status and task_log. If unshared, stop Service with stop_task, keeping its tab. " +
            "Dismiss the exited Failure tab with close_task. Use current run IDs. Verify and report. " +
            "Do not start any tasks, edit files, use shell commands or access other projects.",
        });
        if (result.status !== "done") throw Error(result.message || result.status);
      } finally {
        await closeAgentSession(project, agent, session);
      }
      await emit("fixture-chat-result", "done");
    } catch (error) {
      await emit("fixture-chat-result", String(error).slice(0, 400));
    }
  }, here);
  await emit("fixture-ready", true);
}
void main().catch(error => { document.title = "Failed " + String(error); });
