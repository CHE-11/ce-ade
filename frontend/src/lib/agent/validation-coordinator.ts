import {
  buildValidationFixPrompt,
  hasYamlTasks,
  shouldAutoValidate,
  shouldTriggerAutoFix,
  type SessionVerification,
} from "./validation-policy";
import { useWorkspace } from "../stores/workspace";
import type { TranscriptItem } from "../stores/agents";
import type { WorkModeId } from "../agent-work-modes";
import { relativeTo } from "../paths";

export function extractEditedFilesForTurn(
  project: string,
  turnId: string,
  items: readonly TranscriptItem[],
  changedMap: Record<string, number>,
): string[] {
  const files = new Set<string>(Object.keys(changedMap));
  for (const item of items) {
    if (item.kind !== "tool" || item.turnId !== turnId) continue;
    for (const path of item.editPaths ?? []) {
      const rel = relativeTo(project, path) ?? path;
      if (rel) files.add(rel.replaceAll("\\", "/"));
    }
    for (const content of item.content) {
      if (content.type === "diff" && content.path) {
        const rel = relativeTo(project, content.path) ?? content.path;
        if (rel) files.add(rel.replaceAll("\\", "/"));
      }
    }
  }
  return [...files];
}

export async function runPostTurnValidation(params: {
  project: string;
  sessionKey: string;
  agent: string;
  session: string;
  turnId: string;
  workMode: WorkModeId;
  attempt: number;
  editedFiles: string[];
  canAutoFix: () => boolean;
  sendFix: (prompt: string, nextAttempt: number, verification: SessionVerification) => void;
  onReport?: (verification: SessionVerification | null, reason?: string) => void;
}): Promise<void> {
  if (params.workMode === "ask" || params.workMode === "plan") return;
  if (params.editedFiles.length === 0) return;

  const workspace = useWorkspace.getState();
  const profile = await workspace.discover(params.project, true);
  if (!profile) return params.onReport?.(null, "Workspace checks unavailable.");

  const prefs = workspace.getPrefs(params.project);
  // Gate automatic execution before runChecks can apply saved selectedCheckIds.
  if (!shouldAutoValidate(profile, prefs.autoValidate)) {
    return params.onReport?.(null, hasYamlTasks(profile)
      ? "Project YAML tasks are available for explicit execution. Automatic checks are disabled."
      : "Automatic checks disabled.");
  }

  const verification = await workspace.runChecks(params.project, params.sessionKey, {
    editedFiles: params.editedFiles,
    turnId: params.turnId,
    attempt: params.attempt,
  });
  if (!verification) return params.onReport?.(null, "No validation checks selected.");
  params.onReport?.(verification);
  const current = useWorkspace.getState();
  if (current.verifications[params.sessionKey]?.runId !== verification.runId) return;
  const latest = current.getPrefs(params.project);

  if (
    shouldTriggerAutoFix({
      status: verification.status,
      autoFix: prefs.autoFix && latest.autoFix,
      attempt: params.attempt,
      maxRetries: Math.min(prefs.maxRetries, latest.maxRetries),
      hasQueuedUserTurns: !params.canAutoFix(),
      userCancelled: false,
    })
  ) {
    params.sendFix(buildValidationFixPrompt(verification), params.attempt + 1, verification);
  }
}
