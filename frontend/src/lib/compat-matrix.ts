import type { AgentPermissionMode } from "../../../types/git";
import type { CompatMatrixCase, CompatMatrixCaseResult } from "../../../types/agents";
import { DAEMON_AGENTS, builtinAgentLabel } from "./agent-models";
import { AGENT_PERMISSIONS } from "./agent-security";
import { WORK_MODES, type WorkMode } from "./agent-work-modes";

export const COMPAT_TIMEOUT_SECS = 60;

export function compatPrompt(mode: WorkMode, permission: AgentPermissionMode) {
  const label = AGENT_PERMISSIONS.find((item) => item.mode === permission)?.label ?? permission;
  const body = `Automated compatibility check for ${mode.label} with ${label}. Do not use tools, do not edit files, and do not ask questions. Reply with the single word ok.`;
  if (mode.id === "simple" || !mode.directive.trim()) return body;
  return `<!-- ce-ade-mode -->\n${mode.directive}\n<!-- /ce-ade-mode -->\n\n${body}`;
}

/** Every daemon provider, work mode and security level, in a stable order. */
export function compatMatrixCases(providers: readonly string[] = DAEMON_AGENTS): CompatMatrixCase[] {
  const cases: CompatMatrixCase[] = [];
  for (const provider of providers) {
    for (const mode of WORK_MODES) {
      for (const permission of AGENT_PERMISSIONS) {
        cases.push({
          provider,
          workMode: mode.id,
          permissionMode: permission.mode,
          prompt: compatPrompt(mode, permission.mode),
        });
      }
    }
  }
  return cases;
}

export function compatCaseKey(provider: string, workMode: string, permissionMode: string) {
  return `${provider}\0${workMode}\0${permissionMode}`;
}

export function compatCaseLabel(result: Pick<CompatMatrixCaseResult, "provider" | "workMode" | "permissionMode">) {
  const mode = WORK_MODES.find((item) => item.id === result.workMode)?.label ?? result.workMode;
  const permission = AGENT_PERMISSIONS.find((item) => item.mode === result.permissionMode)?.label ?? result.permissionMode;
  return `${builtinAgentLabel(result.provider)} · ${mode} · ${permission}`;
}

export function formatCompatReport(results: readonly CompatMatrixCaseResult[], summary: string) {
  const lines = [
    "# Compatibility matrix",
    `Generated: ${new Date().toISOString()}`,
    summary,
    "",
  ];
  for (const result of results) {
    const mark = result.skipped ? "SKIP" : result.ok ? "PASS" : "FAIL";
    lines.push(`- [${mark}] ${compatCaseLabel(result)} · ${result.durationMs} ms · ${result.summary}`);
    if (result.effectivePermission !== result.permissionMode) {
      lines.push(`  Effective security: ${result.effectivePermission}`);
    }
    if (result.error) lines.push(`  Error: ${result.error}`);
    if (result.reply) lines.push(`  Reply: ${result.reply.slice(0, 300)}`);
  }
  return lines.join("\n");
}
