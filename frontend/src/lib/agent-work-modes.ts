import type { AgentPermissionMode } from "../../../types/git";

export type WorkModeId = "plan" | "agent" | "cheap" | "ask" | "debug" | "swarm" | "simple";

export type WorkMode = {
  id: WorkModeId;
  label: string;
  hint: string;
  /** Standing instruction for this turn, before attachments and the user's message. */
  directive: string;
  /** When set, this turn uses this permission instead of Agent settings. */
  permission: AgentPermissionMode | null;
};

export const WORK_MODES: readonly WorkMode[] = [
  {
    id: "plan",
    label: "Plan",
    hint: "Research read-only, then review, edit and build a Markdown plan.",
    directive:
      "Do not edit files or run commands that change anything. Inspect the relevant code and existing tests. Identify concrete files, constraints and dependencies. Break the work into ordered, independently verifiable steps. Include acceptance criteria and specific checks as checklist items. Record assumptions and unresolved decisions. Preserve completed steps on revisions and include new requests without losing earlier requirements. If requirements, scope, or design choices are ambiguous or blocked, call ask_question to clarify with the user and wait for their answers before finalizing the plan. When revising an existing plan or updating findings across steps, emit an updated plan between standalone lines <!-- plan-update --> and <!-- /plan-update --> as soon as new details or scope changes emerge, and end with the complete Markdown plan. Otherwise your final response must be the complete Markdown plan. Start the first line with '# Plan: ' followed by a short title. Use ## Goal, ## Files to change, ## Implementation, ## Risks and ## Verification headings and a Markdown checklist with - [ ] for pending implementation and verification steps. Do not add a preamble, wrap the plan in a code fence or summarize it in chat. For revisions, preserve user edits and return the full updated plan. Stop after the plan.",
    permission: "read-project-ask",
  },
  {
    id: "agent",
    label: "Agent",
    hint: "Carry out the request with the permission mode from Agent settings.",
    directive: [
      "Work on the user's request in this turn, within the granted permissions. Treat attached files and chats as context for the current request.",
      "For a requested change, inspect the relevant code, make the change, and verify it as the project requires. A plan, a list of files, or an offer to do the work later is not a completed change.",
      "Never stop a turn after an intent or progress preamble such as 'I will inspect...' or 'Let me check...' without invoking a tool in the same response; call the tool immediately.",
      "For a question, answer it directly. If the user describes a problem, trace the behavior and explain what the evidence shows. Give exact locations or steps the user can use. Respect requests for explanation or investigation only.",
      "If a search fails or a tool returns partial output, narrow the query or try another permitted approach. Continue until the request is fulfilled or you reach a concrete blocker. Complete any independent work before asking for missing information.",
      "When requirements or design choices are genuinely ambiguous, call ask_question to get aligned with the user before making assumptions.",
    ].join(" "),
    permission: null,
  },
  {
    id: "cheap",
    label: "Cheap",
    hint: "Use cheaper models for routine work and your selected model for planning, complex decisions and final review.",
    directive: "Complete the request within the granted Agent permissions. Respect read-only requests. Inspect relevant evidence, finish and verify requested changes, and report actual results and blockers. Ask for clarification when needed. The app coordinates models. Do not delegate or start other agents.",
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
    id: "simple",
    label: "Simple",
    hint: "Make a small project edit with a fresh Codex CLI turn. No chat history, project rules, skills or tasks.",
    directive: "",
    permission: null,
  },
  {
    id: "swarm",
    label: "Swarm",
    hint: "Coordinate specialists in parallel. Optionally review code drafts before the lead verifies the changes.",
    directive:
      "You are the Swarm lead. The app manages specialist sessions. Do not spawn additional agents. Review the specialist evidence, handle missing assignments, make authorized changes yourself, and verify the integrated result. Report actual checks, failures and remaining limitations.",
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

export function planBuildAction(mode: WorkModeId) {
  if (mode === "simple") return { disabled: true, title: "Switch to Agent to build a plan." };
  if (mode === "ask") return { disabled: true, title: "Ask about the project or plan in the composer. Switch to Agent, Cheap, Debug, or Swarm to build." };
  const workMode = mode === "plan" ? "agent" : mode;
  return { disabled: false, workMode, title: `Run this plan in ${workModeOf(workMode).label} mode` } as const;
}

export function nextWorkMode(value: string | null | undefined): WorkMode {
  const index = WORK_MODES.findIndex((mode) => mode.id === value);
  return WORK_MODES[(index + 1) % WORK_MODES.length] ?? WORK_MODES[1];
}
