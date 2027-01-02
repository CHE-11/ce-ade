import { confirm } from "@tauri-apps/plugin-dialog";
import type { OrchestratorRun, OrchestratorSnapshot } from "../../../types/git";
import { orchestratorControl, orchestratorSnapshot } from "./git-client";
import { agentSessions, reopenAgentSession } from "./agent-client";
import type { AgentSession } from "../../../types/agents";

export function managedChat(session: string) {
  return /^(orchestrator|assignment)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(session);
}

export function activeRun(run?: OrchestratorRun) {
  return !!run && ["planning", "running", "reviewing", "verifying"].includes(run.phase);
}

/** Checkpoint copies predate renames, archiving and deletion. Never create a
 * replacement conversation when following a historical assignment link. */
export async function resolveManagedChat(project: string, agent: string, saved: AgentSession, current: () => boolean) {
  const records = await agentSessions(project, agent, true);
  if (!current()) return;
  const chat = records.find(row => row.recordId === saved.recordId && row.name === saved.name && row.orchestratorId === saved.orchestratorId);
  if (!chat?.orchestratorId) throw new Error("This managed conversation is no longer available. Check AI History.");
  if (chat.closed) await reopenAgentSession(project, agent, chat.name, chat.recordId);
  return current() ? chat : undefined;
}

export async function stopManagedChat(project: string, agent: string, session: string) {
  const snapshot = await orchestratorSnapshot(project, agent, session);
  const run = snapshot.runs.at(-1);
  if (!run || !activeRun(run)) throw new Error("Open the Orchestrator to check the latest run.");
  if (snapshot.parent.name === session) return orchestratorControl(snapshot, { action: "stop" });
  const current = run.tasks.find(t => t.attempts.at(-1)?.chat.name === session && t.state === "running");
  if (!current) throw new Error("That attempt is no longer running.");
  return orchestratorControl(snapshot, { action: "stop", task: current.assignment.id });
}

/** Run before hiding rows, dropping drafts or closing tabs. An ordinary tab close
 * never comes here. The native archive/delete guard remains authoritative. */
export async function prepareManagedClose(project: string, agent: string, names: string[], operation: "archive" | "delete" = "archive") {
  const active = new Map<string, OrchestratorSnapshot>();
  const interrupted = "Open the Orchestrator and check daemon activity before continuing.";
  for (const name of names.filter(managedChat)) {
    const snapshot = await orchestratorSnapshot(project, agent, name);
    const run = snapshot.runs.at(-1);
    if (run?.phase === "interrupted") throw new Error(interrupted);
    if (run && activeRun(run)) active.set(run.id, snapshot);
  }
  if (!active.size) return true;
  const goals = Array.from(active.values(), s => s.runs.at(-1)!.goal.slice(0, 120)).join("\n");
  if (!await confirm(`This will stop all workers for the following goals before you ${operation} the selected conversations. Worktrees will be retained.\n\n${goals}`,
    { title: "Stop active Orchestrators?", kind: "warning", okLabel: `Stop and ${operation}`, cancelLabel: "Cancel" })) return false;
  for (const [id, snapshot] of active) {
    await orchestratorControl(snapshot, { action: "stopForArchive", run: id });
    const deadline = Date.now() + 15000;
    for (;;) {
      const next = await orchestratorSnapshot(project, agent, snapshot.parent.name);
      const run = next.runs.at(-1);
      if (run?.id !== id) throw new Error(interrupted);
      if (["completed", "integrated", "failed", "cancelled", "blocked"].includes(run.phase)) break;
      if (!activeRun(run)) throw new Error(interrupted);
      if (Date.now() >= deadline) throw new Error("Stopping is still in progress. No chats were removed. Check the Orchestrator and try again.");
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  return true;
}
