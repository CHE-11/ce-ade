import type {
  DiscoveredTask,
  ValidationCheckResult,
  ValidationCheckSpec,
  ValidationRunResult,
  VerificationStatus,
  WorkspaceProfile,
} from "../../../../types/workbench";
import type { DiagnosticItem } from "./diagnostics";

export type SessionVerification = {
  runId: string;
  turnId: string | null;
  status: VerificationStatus;
  attempt: number;
  maxRetries: number;
  startedAt: number;
  durationMs: number;
  editedFiles: string[];
  checks: ValidationCheckResult[];
  newLspErrors: DiagnosticItem[];
  preExistingLspCount: number;
  summary: string;
};

function matchesPattern(filePath: string, pattern: string): boolean {
  const normFile = filePath.replaceAll("\\", "/").toLowerCase();
  const baseName = normFile.split("/").pop() ?? normFile;
  const normPat = pattern.trim().replaceAll("\\", "/").toLowerCase();
  if (!normPat) return true;
  if (normPat.startsWith("*.")) {
    return baseName.endsWith(normPat.slice(1));
  }
  if (!normPat.includes("*")) {
    return baseName === normPat || normFile === normPat || normFile.endsWith(`/${normPat}`);
  }
  const escaped = normPat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(normPat.includes("/") ? normFile : baseName);
}

function taskMatchesEditedFiles(task: DiscoveredTask, editedFiles: readonly string[]): boolean {
  if (!editedFiles.length || !task.filePatterns.length) return true;
  return editedFiles.some((file) => task.filePatterns.some((pattern) => matchesPattern(file, pattern)));
}

export function selectValidationChecks(
  profile: WorkspaceProfile,
  editedFiles: readonly string[],
  selectedIds?: readonly string[] | null,
): ValidationCheckSpec[] {
  let candidates: DiscoveredTask[];
  if (selectedIds !== undefined && selectedIds !== null) {
    const wanted = new Set(selectedIds.map((id) => id.toLowerCase()));
    candidates = profile.tasks.filter((task) => wanted.has(task.id.toLowerCase()) || wanted.has(task.name.toLowerCase()));
  } else if (profile.hooks.configured) {
    const wanted = new Set(profile.hooks.beforeTurnComplete.map((id) => id.toLowerCase()));
    candidates = profile.tasks.filter((task) => wanted.has(task.id.toLowerCase()) || wanted.has(task.name.toLowerCase()));
  } else {
    candidates = profile.tasks.filter((task) => task.inBeforeTurnComplete);
  }

  if (candidates.length === 0) return [];

  const filtered = editedFiles.length > 0
    ? candidates.filter((task) => taskMatchesEditedFiles(task, editedFiles))
    : candidates;

  // Never silently drop all configured checks just because an edited file didn't match a narrow pattern.
  const chosen = filtered.length > 0 ? filtered : candidates;

  const seen = new Set<string>();
  const specs: ValidationCheckSpec[] = [];
  for (const task of chosen) {
    const key = `${task.command.trim().toLowerCase()}\0${task.cwd.replaceAll("\\", "/").toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    specs.push({
      id: task.id,
      name: task.name,
      command: task.command,
      cwd: task.cwd,
      timeoutSecs: profile.validation.timeoutSecs,
    });
  }
  return specs;
}

export function computeVerificationOutcome(
  run: ValidationRunResult,
  newLspErrors: readonly DiagnosticItem[],
): VerificationStatus {
  if (run.status === "cancelled" || run.checks.some((c) => c.status === "cancelled")) {
    return "cancelled";
  }
  if (run.checks.length === 0) {
    return "inconclusive";
  }
  if (run.status === "failed" || run.checks.some((c) => c.status === "failed")) {
    return "failed";
  }
  if (
    run.status === "inconclusive"
    || run.checks.some((c) => c.status === "timedOut" || c.status === "error" || c.status === "pending" || c.status === "running")
  ) {
    return "inconclusive";
  }
  if (newLspErrors.length > 0) {
    return "failed";
  }
  if (run.status === "passed" && run.checks.every((c) => c.status === "passed")) {
    return "verified";
  }
  return "inconclusive";
}

export function shouldTriggerAutoFix(params: {
  status: VerificationStatus;
  autoFix: boolean;
  attempt: number;
  maxRetries: number;
  hasQueuedUserTurns: boolean;
  userCancelled: boolean;
}): boolean {
  if (params.status !== "failed") return false;
  if (!params.autoFix) return false;
  if (params.userCancelled || params.hasQueuedUserTurns) return false;
  return params.attempt < params.maxRetries;
}

export function summarizeVerification(
  status: VerificationStatus,
  checks: readonly ValidationCheckResult[],
  newLspErrors: readonly DiagnosticItem[],
): string {
  const passed = checks.filter((c) => c.status === "passed").length;
  const failed = checks.filter((c) => c.status === "failed").length;
  if (status === "verified") {
    return `${passed}/${checks.length} ${checks.length === 1 ? "check" : "checks"} passed · 0 new errors`;
  }
  if (status === "failed") {
    const parts: string[] = [];
    if (failed > 0) parts.push(`${failed} ${failed === 1 ? "check" : "checks"} failed`);
    if (newLspErrors.length > 0) parts.push(`${newLspErrors.length} new editor ${newLspErrors.length === 1 ? "error" : "errors"}`);
    return parts.join(" · ") || "Validation failed";
  }
  if (status === "cancelled") return "Validation cancelled";
  if (status === "inconclusive") return "Validation inconclusive (check timed out or could not run)";
  if (status === "running") return `Running ${checks.length} ${checks.length === 1 ? "check" : "checks"}…`;
  return "";
}

export function buildValidationFixPrompt(verification: Pick<SessionVerification, "checks" | "newLspErrors" | "attempt" | "maxRetries">): string {
  const sections: string[] = [
    `Deterministic validation failed after your previous changes (attempt ${verification.attempt + 1}/${verification.maxRetries}). Fix the issues below and verify your changes:`,
  ];

  const failedChecks = verification.checks.filter((c) => c.status !== "passed");
  for (const check of failedChecks) {
    const tail = check.output
      .split(/\r?\n/)
      .slice(-60)
      .join("\n")
      .trim();
    sections.push(
      `### Failed check: ${check.name} (\`${check.command}\`, exit ${check.exitCode ?? "unknown"})\n\`\`\`\n${tail || check.summary || "No output captured."}\n\`\`\``,
    );
  }

  if (verification.newLspErrors.length > 0) {
    const diagLines = verification.newLspErrors
      .slice(0, 25)
      .map((d) => {
        const src = [d.source, d.code].filter(Boolean).join(" ");
        return `- ${d.path}:${d.line}:${d.column} [${d.severity}${src ? ` ${src}` : ""}] ${d.message}`;
      })
      .join("\n");
    sections.push(`### Newly introduced editor diagnostics\n${diagLines}`);
  }

  sections.push("Only fix the errors above; keep unrelated code unchanged.");
  return sections.join("\n\n");
}

export function buildAdeJsonTemplate(profile: WorkspaceProfile): string {
  const tasks: Record<string, Record<string, unknown>> = {};
  const hooks: string[] = [];

  for (const task of profile.tasks) {
    if (task.persistent && Object.keys(tasks).length < 6) {
      tasks[task.name] = {
        command: task.command,
        ...(task.cwd !== profile.root ? { cwd: task.cwd } : {}),
        persistent: true,
        singleton: true,
      };
    }
  }

  for (const task of profile.tasks) {
    if (task.inBeforeTurnComplete || task.category === "validate") {
      if (!(task.name in tasks)) {
        tasks[task.name] = {
          command: task.command,
          ...(task.cwd !== profile.root ? { cwd: task.cwd } : {}),
          ...(task.filePatterns.length ? { filePatterns: task.filePatterns } : {}),
        };
      }
      if (task.inBeforeTurnComplete && !hooks.includes(task.name)) {
        hooks.push(task.name);
      }
    }
  }

  if (Object.keys(tasks).length === 0) {
    tasks.typecheck = { command: "pnpm exec tsc --noEmit" };
    hooks.push("typecheck");
  }

  return `${JSON.stringify(
    {
      tasks,
      hooks: {
        beforeTurnComplete: hooks,
      },
      validation: {
        maxRetries: profile.validation.maxRetries,
        timeoutSecs: profile.validation.timeoutSecs,
        autoFix: profile.validation.autoFix,
      },
    },
    null,
    2,
  )}\n`;
}
