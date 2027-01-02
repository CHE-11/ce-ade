import type { AgentProcessStatus, RunningAgentTurn, TurnStatus } from "../../../types/agents";
import { agentStatus } from "./agent-client";
import { projectOwner, sameProject } from "./paths";

export type AgentActivityKind = "running" | "attention" | "failure" | "cancelled" | "done" | "idle";

export type AgentActivity = {
  kind: AgentActivityKind;
  label: string;
  detail: string | null;
};

/** Last turn this app has seen for one chat. `seen` is true once that chat was open after a finished turn. */
export type TurnRecord = {
  activity: AgentActivity;
  seen: boolean;
};

const RANK: AgentActivityKind[] = ["attention", "failure", "running", "cancelled", "done"];

export function activityKey(project: string, agent: string, session: string) {
  return `${projectOwner(project)}\0${agent}\0${session}`;
}

export function outcomeOf(status: TurnStatus, message: string | null): AgentActivity {
  switch (status) {
    case "done":
      return { kind: "done", label: "Done", detail: null };
    case "cancelled":
      return { kind: "cancelled", label: "Cancelled", detail: message };
    case "permissionDenied":
      return { kind: "attention", label: "Needs Attention", detail: message ?? "The agent needs permission to continue." };
    case "timeout":
      return { kind: "failure", label: "Failure", detail: message ?? "The agent timed out." };
    case "usage":
      return { kind: "failure", label: "Failure", detail: message ?? "The agent command was invalid." };
    case "noSession":
      return { kind: "failure", label: "Failure", detail: message ?? "The agent has no session." };
    case "error":
      return { kind: "failure", label: "Failure", detail: message };
  }
}

/** A stopped agent is reported as "dead", including a normal shutdown. A missing or zero exit code means the next prompt starts the agent again. */
function resumableOwner(status: AgentProcessStatus) {
  return status.state === "dead" && (status.exitCode === null || status.exitCode === 0);
}

function processActivity(status: AgentProcessStatus): AgentActivity | null {
  switch (status.state) {
    case "running":
      return { kind: "running", label: "Running", detail: status.uptime ? `Up ${status.uptime}` : status.summary };
    case "dead": {
      if (resumableOwner(status)) return null;
      const exit = status.exitCode !== null ? `Exit ${status.exitCode}` : null;
      return { kind: "failure", label: "Failure", detail: status.summary ?? status.signal ?? exit };
    }
    case "idle":
      return { kind: "idle", label: "Idle", detail: status.summary };
    case "no-session":
      return null;
  }
}

/** The status to show for one chat. Idle and a missing session stay blank. */
export function chatStatus(record: TurnRecord | undefined, process: AgentProcessStatus | undefined, liveRunning: boolean): AgentActivity | null {
  if (record?.activity.kind === "running") {
    return process?.state === "running" && process.uptime ? { ...record.activity, detail: `Up ${process.uptime}` } : record.activity;
  }
  if (liveRunning && !record) {
    return { kind: "running", label: "Running", detail: process?.uptime ? `Up ${process.uptime}` : null };
  }
  if (record?.activity.kind === "attention" || record?.activity.kind === "failure") return record.activity;
  if (process?.state === "dead") {
    const dead = processActivity(process);
    if (dead) return dead;
  }
  if (record?.activity.kind === "cancelled") return record.activity;
  if (record?.activity.kind === "done") {
    if (!record.seen) return { kind: "attention", label: "Needs Attention", detail: "The agent finished this chat." };
    return record.activity;
  }
  if (process?.state === "running") return processActivity(process);
  return null;
}

export function rollupActivity(items: AgentActivity[]) {
  const kind = RANK.find((item) => items.some((status) => status.kind === item));
  if (!kind) return null;
  const matches = items.filter((status) => status.kind === kind);
  return { activity: matches[0], count: matches.length };
}

/** Live events take precedence over the last daemon snapshot, which can predate a completion. */
export function projectChatStatus(record: TurnRecord | undefined, turn: RunningAgentTurn | undefined, recordId: string | undefined, live: boolean, phase?: string): AgentActivity | null {
  if (live) return chatStatus(undefined, undefined, true);
  if (phase === "blocked" || phase === "interrupted") return { kind: "attention", label: phase === "blocked" ? "Integration blocked" : "Interrupted", detail: null };
  if (phase === "failed") return { kind: "failure", label: "Failed", detail: null };
  if (phase === "cancelled" || phase === "stopped") return { kind: "cancelled", label: "Stopped", detail: null };
  if (phase === "retired") return { kind: "cancelled", label: "Retired", detail: "Excluded from the current plan" };
  if (phase === "previous") return null;
  if (phase === "reviewed" || phase === "integrated" || phase === "completed") return { kind: "done", label: "Completed", detail: phase };
  // A coordinating parent between turns must not add a phantom worker.
  if (phase === "running" && !turn && record?.activity.kind === "done") return null;
  return chatStatus(record, undefined, Boolean(recordId && turn?.recordId === recordId));
}

/** Archived chats can still have cached activity or pending requests. Only listed chats contribute. */
export function projectChatActivity(
  projectPath: string,
  sessions: { agent: string; session: string; recordId: string; phase?: string }[],
  activity: Record<string, TurnRecord>,
  turns: Record<string, RunningAgentTurn>,
  liveProject: string | null,
  liveRunning: ReadonlySet<string>,
  requests: { approvals: readonly string[]; questions: readonly string[]; plans: ReadonlySet<string> },
) {
  const keys = new Set<string>();
  const statuses: AgentActivity[] = [];
  for (const { agent, session, recordId, phase } of sessions) {
    const key = activityKey(projectPath, agent, session);
    if (keys.has(key)) continue;
    keys.add(key);
    const live = Boolean(liveProject && sameProject(liveProject, projectPath) && liveRunning.has(`${agent}\0${session}`));
    const status = projectChatStatus(activity[key], turns[key], recordId, live, phase);
    if (status) statuses.push(status);
  }
  return {
    statuses,
    hasApproval: requests.approvals.some(key => keys.has(key)),
    hasQuestion: requests.questions.some(key => keys.has(key)),
    hasPlan: [...requests.plans].some(key => keys.has(key)),
  };
}

export async function pollSessionStatuses(targets: { project: string; agent: string; session: string }[], cancelled: () => boolean) {
  const updates: Record<string, AgentProcessStatus> = {};
  let cursor = 0;
  const worker = async () => {
    while (!cancelled()) {
      const target = targets[cursor];
      cursor += 1;
      if (!target) return;
      try {
        updates[activityKey(target.project, target.agent, target.session)] = await agentStatus(target.project, target.agent, target.session);
      } catch {
        // A probe that fails leaves the last status in place.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => worker()));
  return updates;
}
