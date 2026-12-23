import type {
  DiscoveredTask,
  ValidationCheckResult,
  ValidationCheckSpec,
  ValidationRunResult,
  VerificationStatus,
  WorkspaceProfile,
} from "../../../../types/workbench";
import type { DiagnosticItem } from "./diagnostics";
import type { CheapLimits } from "../../../../types/git";

export type SessionVerification = {
  project?: string;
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

export function hasYamlTasks(profile: WorkspaceProfile): boolean {
  // Older discovery snapshots may identify YAML tasks only by their source.
  return Boolean(profile.taskConfigFile) || profile.tasks.some((task) => task.source === "ce-ade");
}

export function shouldAutoValidate(profile: WorkspaceProfile, autoValidate: boolean): boolean {
  return !hasYamlTasks(profile) && (autoValidate || profile.hooks.configured);
}

export function recommendValidationChecks(
  profile: WorkspaceProfile,
  editedFiles: readonly string[],
): ValidationCheckSpec[] {
  if (!hasYamlTasks(profile)) return selectValidationChecks(profile, editedFiles);
  const recommendations = profile.tasks.filter((task) =>
    task.source === "ce-ade"
    && (task.category === "validate" || task.category === "test")
    && !task.persistent
    && taskMatchesEditedFiles(task, editedFiles),
  );
  return validationSpecs(profile, recommendations);
}

export function selectValidationChecks(
  profile: WorkspaceProfile,
  editedFiles: readonly string[],
  selectedIds?: readonly string[] | null,
  manual = selectedIds != null,
): ValidationCheckSpec[] {
  const explicit = selectedIds != null;
  if (!explicit && hasYamlTasks(profile)) return [];

  const ids = selectedIds ?? (profile.hooks.configured ? profile.hooks.beforeTurnComplete : null);
  const wanted = ids == null ? null : new Set(ids.map((id) => id.toLowerCase()));
  const candidates = profile.tasks.filter((task) => wanted
    ? wanted.has(task.id.toLowerCase()) || wanted.has(task.name.toLowerCase())
    : task.inBeforeTurnComplete,
  );

  // An explicit request is independent of the files edited in the last turn.
  if (explicit && manual) return validationSpecs(profile, candidates);
  const matching = candidates.filter((task) => taskMatchesEditedFiles(task, editedFiles));
  // Only configured JSON hooks retain the all-unmatched fallback.
  return validationSpecs(profile, matching.length === 0 && profile.hooks.configured ? candidates : matching);
}

function validationSpecs(profile: WorkspaceProfile, chosen: readonly DiscoveredTask[]): ValidationCheckSpec[] {

  const seen = new Set<string>();
  const specs: ValidationCheckSpec[] = [];
  for (const task of chosen) {
    if (!task.command.trim()) continue;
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
  if (run.status === "passed" && run.checks.every((c) => c.status === "passed" && c.exitCode === 0)) {
    return "verified";
  }
  return "inconclusive";
}

/** Keep automatic repairs below the ceiling captured at submission. */
export function validationFixMode(limits: CheapLimits | undefined) {
  return limits ? { workMode: "cheap" as const, cheap: limits } : { workMode: "agent" as const };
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
  const passed = checks.filter((c) => c.status === "passed" && c.exitCode === 0).length;
  const failed = checks.filter((c) => c.status === "failed").length;
  if (status === "verified") {
    if (!checks.length || passed !== checks.length || newLspErrors.length > 0) {
      return "Validation inconclusive (successful execution was not confirmed)";
    }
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
  const validation = {
    maxRetries: profile.validation.maxRetries,
    timeoutSecs: profile.validation.timeoutSecs,
    autoFix: profile.validation.autoFix,
  };
  return JSON.stringify({ validation }, null, 2) + "\n";
}
