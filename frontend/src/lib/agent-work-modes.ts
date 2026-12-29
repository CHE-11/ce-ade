import type { AgentPermissionMode } from "../../../types/git";
import {
  allModes,
  isBuiltinMode,
  modeDirective,
  modeOf,
  modePermission,
  visibleModes,
  type WorkModeId,
} from "./agent-modes";

export type { WorkModeId };

export type WorkMode = {
  id: WorkModeId;
  label: string;
  hint: string;
  /** Standing instruction for this turn, before attachments and the user's message. */
  directive: string;
  /** When set, this turn uses this permission instead of Agent settings. */
  permission: AgentPermissionMode | null;
};

function asWorkMode(id: string): WorkMode {
  const mode = modeOf(id);
  return {
    id: mode.id,
    label: mode.label,
    hint: mode.hint,
    directive: modeDirective(mode),
    permission: modePermission(mode),
  };
}

export const WORK_MODES: readonly WorkMode[] = allModes([]).map((mode) => asWorkMode(mode.id));

export function isWorkMode(value: string): value is WorkModeId {
  return allModes().some((mode) => mode.id === value) || isBuiltinMode(value);
}

export function workModeOf(value: string | null | undefined): WorkMode {
  return asWorkMode(modeOf(value).id);
}

export function planBuildAction(mode: WorkModeId) {
  const resolved = modeOf(mode);
  if (resolved.id === "security-test") return { disabled: true, title: "Security Test is read-only. Switch to Agent to build." };
  if (resolved.id === "simple" || (!resolved.builtin && !resolved.context.rules && !resolved.context.mcp)) {
    return { disabled: true, title: "Switch to Agent to build a plan." };
  }
  if (resolved.id === "ask" || (!resolved.builtin && resolved.permission === "read-project-strict")) {
    return { disabled: true, title: "Ask about the project or plan in the composer. Switch to Agent, Cheap, Debug, or Swarm to build." };
  }
  const workMode = resolved.id === "plan" ? "agent" : resolved.id;
  return { disabled: false, workMode, title: `Run this plan in ${workModeOf(workMode).label} mode` } as const;
}

export function nextWorkMode(value: string | null | undefined): WorkMode {
  const modes = visibleModes();
  const index = modes.findIndex((mode) => mode.id === value);
  const next = modes[(index + 1) % modes.length] ?? modes.find((mode) => mode.id === "agent") ?? modes[0];
  return asWorkMode(next.id);
}

export function catalogWorkModes(): WorkMode[] {
  return visibleModes().map((mode) => asWorkMode(mode.id));
}
