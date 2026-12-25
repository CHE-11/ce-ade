import { ensureAgentSession, setSessionWorktree } from "./agent-client";
import { createWorktree } from "./git-client";
import { generateWorktreeNames } from "./ai-chat-gateway";

export type WorktreeIntent = {
  recordId: string | null;
  path?: string;
  stage?: string;
  failed?: boolean;
};

type Preparation = {
  project: string;
  agent: string;
  session: string;
  simple: boolean;
  model: string;
  prompt: string;
  intent: WorktreeIntent;
  signal: AbortSignal;
  current: (recordId: string | null) => boolean;
  progress: (intent: WorktreeIntent) => void;
};

// Exact errors returned under the native worktree management lock.
const collisions = new Set([
  "Choose an unused host worktree folder name",
  "Choose an unused local branch name",
]);

export async function prepareWorktree(job: Preparation) {
  const { project, agent, session, signal } = job;
  let { recordId, path } = job.intent;
  function check() {
    signal.throwIfAborted();
    if (!job.current(recordId)) throw new Error("The chat changed. Reopen it before sending.");
  }
  function stage(label: string) {
    check();
    job.progress({ recordId, path, stage: label });
  }
  check();
  if (!job.prompt.trim()) throw new Error("Enter a prompt to name the worktree.");
  if (!path && !job.model.trim()) throw new Error("Choose a worktree naming model in AI Agent settings.");
  if (!recordId) {
    stage("Connecting conversation…");
    recordId = (await ensureAgentSession(project, agent, session, job.simple)).recordId;
    if (!recordId) throw new Error("Reopen the chat before creating a worktree.");
  }
  if (!path) {
    stage("Generating worktree name…");
    const names = await generateWorktreeNames(job.model, job.prompt, signal);
    if (!names) throw new Error("Check the worktree naming model in AI Agent settings.");
    stage("Creating worktree…");
    for (let attempt = 1; attempt <= 20; attempt++) {
      check();
      const suffix = attempt === 1 ? "" : "-" + attempt;
      try {
        path = await createWorktree(project, ".", names.folder + suffix, names.branch + suffix, "HEAD");
        break;
      } catch (error) {
        if (!collisions.has(error instanceof Error ? error.message : String(error))) throw error;
      }
    }
    if (!path) throw new Error("Worktree names are taken. Choose a name manually.");
    // Git may finish after Stop. Keep this checkout available for a binding retry.
    if (job.current(recordId)) job.progress({ recordId, path, stage: "Connecting conversation…" });
  } else {
    stage("Connecting conversation…");
  }
  check();
  await setSessionWorktree(project, agent, session, recordId, path);
  check();
  return { recordId, path };
}
