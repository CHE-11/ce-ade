import type { AgentPermissionMode } from "../../../types/git";

export type WorkModeId = "plan" | "agent" | "ask" | "debug" | "swarm";

export type WorkMode = {
  id: WorkModeId;
  label: string;
  hint: string;
  /** Standing instruction prepended to the prompt. Agent sends the user's text alone. */
  directive: string;
  /** When set, this turn uses this permission instead of Agent settings. */
  permission: AgentPermissionMode | null;
};

export const WORK_MODES: readonly WorkMode[] = [
  {
    id: "plan",
    label: "Plan",
    hint: "Research the codebase and reply with a plan. Reads only.",
    directive:
      "Do not edit files or run commands that change anything. Research the codebase, ask any questions you need, then reply with a concrete implementation plan: the files to change, the steps, and the risks. Stop after the plan.",
    permission: "read-project-ask",
  },
  {
    id: "agent",
    label: "Agent",
    hint: "Carry out the request with the permission mode from Agent settings.",
    directive: "",
    permission: null,
  },
  {
    id: "ask",
    label: "Ask",
    hint: "Explain the code. Reads only.",
    directive: "Answer from the codebase. Read and search only. Do not edit files, do not run commands that change anything, and do not write a patch unless asked.",
    permission: "read-project-ask",
  },
  {
    id: "debug",
    label: "Debug",
    hint: "Investigate with evidence, then make a targeted fix. Uses the permission mode from Agent settings.",
    directive:
      "Debug this. State a few hypotheses, add the smallest logging or checks that can distinguish them, and say what to reproduce. After there is runtime evidence, make a targeted fix and remove the temporary instrumentation. Do not guess a fix first.",
    permission: null,
  },
  {
    id: "swarm",
    label: "Swarm",
    hint: "Split the task into workstreams and do them one at a time in this session. Uses the permission mode from Agent settings.",
    directive:
      "Split this into independent workstreams. Do them one at a time in this session, in an order that avoids conflicts. For each workstream, say what it owns, do that work, then move on. Do not start a second agent process.",
    permission: null,
  },
];

const WORK_MODE_IDS = new Set<string>(WORK_MODES.map((mode) => mode.id));

export function isWorkMode(value: string): value is WorkModeId {
  return WORK_MODE_IDS.has(value);
}

export function workModeOf(value: string | null | undefined): WorkMode {
  return WORK_MODES.find((mode) => mode.id === value) ?? WORK_MODES[1];
}

export function nextWorkMode(value: string | null | undefined): WorkMode {
  const index = WORK_MODES.findIndex((mode) => mode.id === value);
  return WORK_MODES[(index + 1) % WORK_MODES.length] ?? WORK_MODES[1];
}
