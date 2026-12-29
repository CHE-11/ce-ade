import type {
  AgentPermissionMode,
  ModeDefinition,
  ModeEdge,
  ModeEngine,
  ModeGraph,
  ModeNode,
  ModeSpec,
  ModeToolId,
  ThinkingMode,
} from "../../../types/git";
let readSavedModes: () => ModeDefinition[] = () => [];

export function setModeCatalogReader(reader: () => ModeDefinition[]) {
  readSavedModes = reader;
}

export const BUILTIN_MODE_IDS = ["plan", "agent", "cheap", "jev", "ask", "debug", "swarm", "simple", "security-test"] as const;
export type BuiltinWorkModeId = typeof BUILTIN_MODE_IDS[number];
export type WorkModeId = string;

export const MODE_TOOLS: { id: ModeToolId; label: string; server: string }[] = [
  { id: "browser", label: "Browser", server: "ce-ade-browser" },
  { id: "questions", label: "Questions", server: "ce-ade-questions" },
  { id: "tasks", label: "Tasks", server: "tasks" },
  { id: "computer", label: "Computer", server: "ce-ade-computer" },
  { id: "codemode", label: "Code Mode", server: "ce-ade-codemode" },
];

export const SIMPLE_ATTACHMENT_DIRECTIVE = "Keep edits focused. Skip builds and checks unless requested.";

const FULL_CONTEXT = { rules: true, skills: true, mcp: true, taskGuidance: true, allModels: false };
const SIMPLE_CONTEXT = { rules: false, skills: false, mcp: false, taskGuidance: false, allModels: false };

const PLAN_DIRECTIVE =
  "Do not edit files or run commands that change anything. Inspect the relevant code and existing tests. Identify concrete files, constraints and dependencies. Break the work into ordered, independently verifiable steps. Include acceptance criteria and specific checks as checklist items. Record assumptions and unresolved decisions. Preserve completed steps on revisions and include new requests without losing earlier requirements. If requirements, scope, or design choices are ambiguous or blocked, call ask_question to clarify with the user and wait for their answers before finalizing the plan. When revising an existing plan or updating findings across steps, emit an updated plan between standalone lines <!-- plan-update --> and <!-- /plan-update --> as soon as new details or scope changes emerge, and end with the complete Markdown plan. Otherwise your final response must be the complete Markdown plan. Start the first line with '# Plan: ' followed by a short title. Use ## Goal, ## Files to change, ## Implementation, ## Risks and ## Verification headings and a Markdown checklist with - [ ] for pending implementation and verification steps. Do not add a preamble, wrap the plan in a code fence or summarize it in chat. For revisions, preserve user edits and return the full updated plan. Stop after the plan.";

const AGENT_DIRECTIVE = [
  "Work on the user's request in this turn, within the granted permissions. Treat attached files and chats as context for the current request.",
  "For a requested change, inspect the relevant code, make the change, and verify it as the project requires. A plan, a list of files, or an offer to do the work later is not a completed change.",
  "Never stop a turn after an intent or progress preamble such as 'I will inspect...' or 'Let me check...' without invoking a tool in the same response; call the tool immediately.",
  "For a question, answer it directly. If the user describes a problem, trace the behavior and explain what the evidence shows. Give exact locations or steps the user can use. Respect requests for explanation or investigation only.",
  "If a search fails or a tool returns partial output, narrow the query or try another permitted approach. Continue until the request is fulfilled or you reach a concrete blocker. Complete any independent work before asking for missing information.",
  "When requirements or design choices are genuinely ambiguous, call ask_question to get aligned with the user before making assumptions.",
].join(" ");

function node(partial: Partial<ModeNode> & Pick<ModeNode, "id" | "kind" | "title">): ModeNode {
  return {
    instruction: "",
    provider: null,
    model: null,
    thinking: null,
    permission: "inherit",
    tools: null,
    isolate: false,
    ...partial,
  };
}

export const SECURITY_TEST = "security-test";
// Providers run without native tools. Only ce-ade handles review requests.
export const SECURITY_PROVIDERS = ["codex", "claude", "pi"];

export const SECURITY_TOOLS = [
  { id: "read_file", label: "Read files" },
  { id: "search_code", label: "Search code" },
  { id: "list_directory", label: "List directories" },
  { id: "git_history", label: "Git history" },
  { id: "git_diff", label: "File diffs" },
] as const;

export const securityToolIds = SECURITY_TOOLS.map(tool => tool.id);

function securityGraph(): ModeGraph {
  const step = (id: string, kind: ModeNode["kind"], title: string, instruction: string) =>
    node({ id, kind, title, instruction, permission: "read-project-strict", tools: [], isolate: true });
  return {
    nodes: [
      step("parallel", "parallel", "Branch snapshot", "Collect eligible branch and local changes once."),
      step("review-a", "review", "Reviewer A", "Review all changes with emphasis on identity, access and privacy."),
      step("review-b", "review", "Reviewer B", "Review all changes with emphasis on input, paths, dependencies and configuration."),
      step("join", "join", "Collect concerns", "Wait for both independent reports."),
      step("finish", "finish", "Finalizer", "Check evidence, reconcile disagreements and prioritize defensive recommendations."),
    ],
    edges: [edge("parallel", "review-a"), edge("parallel", "review-b"),
      edge("review-a", "join"), edge("review-b", "join"), edge("join", "finish")],
  };
}

export function securityRoles(mode: ModeDefinition) {
  return mode.graph.nodes.filter(item => item.kind === "review" || item.kind === "finish");
}

export function securityProblem(mode: ModeDefinition, enabled?: readonly string[] | null) {
  if (mode.id !== SECURITY_TEST) return null;
  const roles = securityRoles(mode);
  const ids = roles.map(role => role.provider?.trim().toLowerCase() ?? "");
  if (ids.length !== 3 || ids.some(id => !id)) return "Choose two reviewers and a finalizer in Modes.";
  if (new Set(ids).size !== 3) return "Choose three different providers.";
  if (ids.some(id => !SECURITY_PROVIDERS.includes(id) || (enabled != null && !enabled.includes(id))))
    return "Enable Codex, Claude and Pi in Agent settings for isolated review.";
  return null;
}

function edge(from: string, to: string, when: ModeEdge["when"] = "always"): ModeEdge {
  return { from, to, when };
}

function turnGraph(instruction: string, permission: ModeNode["permission"] = "inherit"): ModeGraph {
  return {
    nodes: [
      node({ id: "turn", kind: "turn", title: "Turn", instruction, permission }),
      node({ id: "finish", kind: "finish", title: "Reply", instruction: "Give the final response for this turn." }),
    ],
    edges: [edge("turn", "finish")],
  };
}

function cheapGraph(): ModeGraph {
  return {
    nodes: [
      node({ id: "engine", kind: "engine", title: "Cheap engine", engine: "cheap", instruction: "Plan, work with a cheaper model, verify, review, then finalize." }),
      node({ id: "plan", kind: "turn", title: "Planning", isolate: true, instruction: "Plan only. Return JSON with work and checks." }),
      node({ id: "work", kind: "turn", title: "Working", isolate: true, instruction: "Perform only the routine assignment." }),
      node({ id: "verify", kind: "verify", title: "Verifying", isolate: true, permission: "read-project-strict", instruction: "Verify the assignment. Do not edit." }),
      node({ id: "review", kind: "review", title: "Reviewing", isolate: true, permission: "read-project-strict", instruction: "Review actual changes. Return FIX or findings." }),
      node({ id: "correct", kind: "turn", title: "Correcting", isolate: true, instruction: "Correct only the reviewed issue." }),
      node({ id: "finish", kind: "finish", title: "Finalizing", instruction: "Complete the request within the granted Agent permissions. Respect read-only requests. Inspect relevant evidence, finish and verify requested changes, and report actual results and blockers. Ask for clarification when needed. The app coordinates models. Do not delegate or start other agents." }),
    ],
    edges: [
      edge("engine", "plan"),
      edge("plan", "work"),
      edge("work", "verify"),
      edge("verify", "review"),
      edge("review", "correct", "on-fix"),
      edge("review", "finish", "always"),
      edge("correct", "finish"),
    ],
  };
}

function swarmGraph(): ModeGraph {
  return {
    nodes: [
      node({ id: "engine", kind: "engine", title: "Swarm engine", engine: "swarm", instruction: "Plan, run specialists, then integrate." }),
      node({ id: "planner", kind: "turn", title: "Planner", isolate: true, instruction: "Split the work into specialist assignments." }),
      node({ id: "workers", kind: "parallel", title: "Specialists", isolate: true, instruction: "Complete the assigned files." }),
      node({ id: "join", kind: "join", title: "Collect", instruction: "Wait for specialist evidence." }),
      node({ id: "finish", kind: "finish", title: "Lead", instruction: "You are the Swarm lead. The app manages specialist sessions. Do not spawn additional agents. Review the specialist evidence, handle missing assignments, make authorized changes yourself, and verify the integrated result. Report actual checks, failures and remaining limitations." }),
    ],
    edges: [edge("engine", "planner"), edge("planner", "workers"), edge("workers", "join"), edge("join", "finish")],
  };
}

function builtin(
  id: BuiltinWorkModeId,
  label: string,
  hint: string,
  instruction: string,
  permission: ModeDefinition["permission"],
  extras: Partial<ModeDefinition> = {},
): ModeDefinition {
  return {
    id,
    label,
    hint,
    builtin: true,
    hidden: false,
    permission,
    context: id === "simple" ? SIMPLE_CONTEXT : FULL_CONTEXT,
    provider: null,
    model: null,
    thinking: null,
    tools: id === "simple" ? [] : null,
    graph: id === "cheap" ? cheapGraph() : id === "swarm" ? swarmGraph() : turnGraph(instruction, permission === "inherit" ? "inherit" : permission),
    slash: id === "plan" || id === "ask" || id === "swarm" || id === "cheap" ? id : undefined,
    ...extras,
  };
}

export const BUILTIN_MODES: readonly ModeDefinition[] = [
  builtin("plan", "Plan", "Research read-only, then review, edit and build a Markdown plan.", PLAN_DIRECTIVE, "read-project-strict"),
  builtin("agent", "Agent", "Carry out the request with the permission mode from Agent settings.", AGENT_DIRECTIVE, "inherit"),
  builtin("cheap", "Cheap", "Use cheaper models for routine work and your selected model for planning, complex decisions and final review.", "Complete the request within the granted Agent permissions. Respect read-only requests. Inspect relevant evidence, finish and verify requested changes, and report actual results and blockers. Ask for clarification when needed. The app coordinates models. Do not delegate or start other agents.", "inherit"),
  builtin("ask", "Ask", "Explain the code. Reads only.", "Answer from the codebase. Read and search only. Do not edit files, do not run commands that change anything, and do not write a patch unless asked.", "read-project-strict"),
  builtin("debug", "Debug", "Investigate with evidence, then make a targeted fix. Uses the permission mode from Agent settings.", "Debug this. State a few hypotheses, add the smallest logging or checks that can distinguish them, and say what to reproduce. After there is runtime evidence, make a targeted fix and remove the temporary instrumentation. Do not guess a fix first.", "inherit"),
  builtin("jev", "Jev", "Send the prompt to TypeSafe Jev. Use a lighter model for routine, low-risk work and keep the selected model otherwise.", "", "inherit", {
    graph: {
      nodes: [
        node({ id: "jev", kind: "jev", title: "Jev router", instruction: "" }),
        node({ id: "finish", kind: "finish", title: "Agent reply", instruction: AGENT_DIRECTIVE }),
      ],
      edges: [edge("jev", "finish")],
    },
  }),
  builtin("simple", "Simple", "Chat or edit files without ce-ade rules, skills, task guidance or MCP servers.", "", "inherit"),
  builtin("swarm", "Swarm", "Coordinate specialists in parallel. Optionally review code drafts before the lead verifies the changes.", "You are the Swarm lead. The app manages specialist sessions. Do not spawn additional agents. Review the specialist evidence, handle missing assignments, make authorized changes yourself, and verify the integrated result. Report actual checks, failures and remaining limitations.", "inherit"),
  builtin(SECURITY_TEST, "Security Test", "Review branch changes with two independent security reviewers and a third agent that consolidates their findings.", "", "read-project-strict", {
    slash: SECURITY_TEST, graph: securityGraph(), tools: [...securityToolIds], context: SIMPLE_CONTEXT,
  }),
];

export function isBuiltinMode(id: string): id is BuiltinWorkModeId {
  return (BUILTIN_MODE_IDS as readonly string[]).includes(id);
}

export function slugModeId(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

export function cloneMode<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function normalizeMode(raw: Partial<ModeDefinition> & { id: string }): ModeDefinition {
  const fallback = BUILTIN_MODES.find((mode) => mode.id === raw.id) ?? BUILTIN_MODES[1];
  if (raw.id === SECURITY_TEST) {
    const locked = cloneMode(fallback);
    locked.hidden = raw.hidden === true;
    // An existing empty list retains snapshot-only access.
    locked.tools = securityToolIds.filter(id => Array.isArray(raw.tools) && raw.tools.includes(id));
    for (const role of securityRoles(locked)) {
      const saved = raw.graph?.nodes?.find(item => item.id === role.id);
      role.provider = saved?.provider?.trim().toLowerCase() || null;
      role.model = saved?.model?.trim() || null;
      role.thinking = saved?.thinking ?? null;
    }
    return locked;
  }
  const graph = raw.graph?.nodes?.length ? raw.graph : cloneMode(fallback.graph);
  return {
    id: raw.id,
    label: (raw.label ?? fallback.label).trim() || fallback.label,
    hint: raw.hint ?? fallback.hint,
    builtin: isBuiltinMode(raw.id),
    hidden: raw.hidden === true,
    slash: raw.slash?.trim() || undefined,
    permission: raw.permission ?? fallback.permission,
    context: { ...fallback.context, ...raw.context },
    provider: raw.provider ?? null,
    model: raw.model ?? null,
    thinking: (raw.thinking as ThinkingMode | null) ?? null,
    tools: raw.tools === undefined ? fallback.tools : raw.tools,
    graph: {
      nodes: graph.nodes.map((item) => node({ ...item, id: item.id, kind: item.kind, title: item.title || item.id })),
      edges: (graph.edges ?? []).map((item) => edge(item.from, item.to, item.when || "always")),
    },
  };
}

export function mergeCatalog(saved: readonly ModeDefinition[] | null | undefined): ModeDefinition[] {
  const overlays = new Map((saved ?? []).filter((mode) => mode && typeof mode.id === "string").map((mode) => [mode.id, mode]));
  const collision = overlays.get(SECURITY_TEST);
  if (collision && collision.builtin === false) {
    let id = "security-test-custom";
    for (let i = 2; overlays.has(id); i++) id = "security-test-custom-" + i;
    overlays.delete(SECURITY_TEST);
    overlays.set(id, { ...collision, id, slash: collision.slash === SECURITY_TEST ? id : collision.slash });
  }
  const builtins = BUILTIN_MODES.map((mode) => {
    const overlay = overlays.get(mode.id);
    overlays.delete(mode.id);
    return overlay ? normalizeMode({ ...cloneMode(mode), ...overlay, id: mode.id, builtin: true }) : cloneMode(mode);
  });
  const custom = [...overlays.values()]
    .filter((mode) => !isBuiltinMode(mode.id) && slugModeId(mode.id) === mode.id)
    .map((mode) => normalizeMode({ ...mode, builtin: false }));
  return [...builtins, ...custom];
}

export function savedModes(): ModeDefinition[] {
  try {
    return readSavedModes() ?? [];
  } catch {
    return [];
  }
}

export function allModes(saved: readonly ModeDefinition[] | null | undefined = savedModes()): ModeDefinition[] {
  return mergeCatalog(saved);
}

export function visibleModes(saved?: readonly ModeDefinition[] | null): ModeDefinition[] {
  return allModes(saved).filter((mode) => !mode.hidden);
}

export function modeOf(value: string | null | undefined, saved?: readonly ModeDefinition[] | null): ModeDefinition {
  const modes = allModes(saved);
  return modes.find((mode) => mode.id === value) ?? modes.find((mode) => mode.id === "agent") ?? cloneMode(BUILTIN_MODES[1]);
}

export function publicNode(mode: ModeDefinition): ModeNode {
  return mode.graph.nodes.find((item) => item.kind === "finish")
    ?? mode.graph.nodes.find((item) => item.kind === "turn")
    ?? mode.graph.nodes[0];
}

export function modeDirective(mode: ModeDefinition): string {
  if (engineOf(mode) === "cheap" || engineOf(mode) === "swarm") {
    return (mode.graph.nodes.find((item) => item.kind === "finish")?.instruction || "").trim();
  }
  const turn = mode.graph.nodes.find((item) => item.kind === "turn" && !item.isolate)
    ?? mode.graph.nodes.find((item) => item.kind === "turn");
  return (turn?.instruction || "").trim();
}

export function modePermission(mode: ModeDefinition): AgentPermissionMode | null {
  return mode.permission === "inherit" ? null : mode.permission;
}

export function isSimpleMode(mode: ModeDefinition | string): boolean {
  const resolved = typeof mode === "string" ? modeOf(mode) : mode;
  return resolved.id === "simple" || (!resolved.context.rules && !resolved.context.skills && !resolved.context.mcp);
}

export function engineOf(mode: ModeDefinition): ModeEngine {
  if (mode.graph.nodes.some(item => item.kind === "jev")) return "pipeline";
  if (mode.graph.nodes.some((item) => item.kind === "engine" && item.engine === "cheap")) return "cheap";
  if (mode.graph.nodes.some((item) => item.kind === "engine" && item.engine === "swarm")) return "swarm";
  const steps = mode.graph.nodes.filter((item) => ["turn", "route", "parallel", "review", "verify"].includes(item.kind));
  const delegates = Boolean(mode.provider?.trim())
    || steps.some((item) => Boolean(item.provider?.trim() || item.model?.trim() || item.isolate));
  return steps.length > 1 || delegates ? "pipeline" : "turn";
}

export function modeProviders(mode: ModeDefinition): string[] {
  const unique: string[] = [];
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !unique.includes(trimmed)) unique.push(trimmed);
  };
  add(mode.provider);
  for (const item of mode.graph.nodes) {
    if (item.kind !== "finish" || mode.id === SECURITY_TEST) add(item.provider);
  }
  return unique;
}

export function isBuiltinModified(mode: ModeDefinition): boolean {
  if (!mode.builtin) return false;
  const baseline = BUILTIN_MODES.find((item) => item.id === mode.id);
  return baseline ? JSON.stringify(mode) !== JSON.stringify(baseline) : false;
}

export function modeSpecOf(mode: ModeDefinition): ModeSpec {
  const engine = engineOf(mode);
  const resolvedGraph: ModeGraph | undefined = engine === "pipeline"
    ? {
        edges: mode.graph.edges.map((item) => ({ ...item })),
        nodes: mode.graph.nodes.map((item) => {
          if (item.kind === "jev") return { ...item, provider: null, model: null, thinking: null };
          if (item.kind === "finish" && mode.id !== SECURITY_TEST) {
            return {
              ...item,
              provider: null,
              thinking: item.thinking ?? mode.thinking,
              tools: item.tools ?? mode.tools,
            };
          }
          const provider = item.provider?.trim() || mode.provider?.trim() || null;
          const inheritedProvider = !item.provider?.trim();
          return {
            ...item,
            provider,
            model: item.model?.trim() || (inheritedProvider ? mode.model?.trim() || null : null),
            thinking: item.thinking ?? mode.thinking,
            tools: item.tools ?? mode.tools,
          };
        }),
      }
    : undefined;
  return {
    id: mode.id,
    engine,
    simple: isSimpleMode(mode),
    permission: modePermission(mode),
    tools: mode.tools,
    graph: resolvedGraph,
    jevAllModels: mode.context.allModels === true && resolvedGraph?.nodes.some(item => item.kind === "jev") ? true : undefined,
  };
}

export function previewPrompt(mode: ModeDefinition, user = "Do the requested work.") {
  if (mode.id === SECURITY_TEST) return [...securityRoles(mode).map(role => role.title + " · " + role.instruction), user].join("\n\n");
  const directive = modeDirective(mode) || (isSimpleMode(mode) ? SIMPLE_ATTACHMENT_DIRECTIVE : "");
  const instruction = directive ? `<!-- ce-ade-mode -->\n${directive}\n<!-- /ce-ade-mode -->` : "";
  return [instruction, user].filter(Boolean).join("\n\n");
}

export function previewNodePrompt(node: ModeNode, context: ModeDefinition["context"], user = "Do the requested work.") {
  if (node.kind === "jev") {
    const input = context.allModels ? "the prompt and the current provider’s available models (JSON)" : "only the prompt text";
    return `TypeSafe Jev checks complexity and risk using ${input}.\n\n${user}`;
  }
  const instruction = node.instruction.trim();
  const block = instruction ? `<!-- ce-ade-mode -->\n${instruction}\n<!-- /ce-ade-mode -->` : "";
  return [block, user].filter(Boolean).join("\n\n");
}

export function previewPipelineSummary(mode: ModeDefinition, labelOf: (agent: string) => string = (value) => value): string {
  const engine = engineOf(mode);
  if (engine === "cheap") return "Uses the built-in Cheap engine to plan, delegate routine work to cheaper models, verify, review, and finalize.";
  if (engine === "swarm") return "Uses the built-in Swarm engine to plan, run parallel specialist worktrees, collect results, and finalize.";
  const lines: string[] = [];
  if (mode.id === SECURITY_TEST) {
    const tools = SECURITY_TOOLS.filter(tool => mode.tools?.includes(tool.id));
    lines.push(tools.length ? "Read-only tools · " + tools.map(tool => tool.label).join(", ") : "Snapshot only");
  }
  for (const item of mode.graph.nodes) {
    const outgoing = mode.graph.edges.filter((entry) => entry.from === item.id);
    const provider = item.kind === "jev" ? "TypeSafe · routine → lighter, otherwise → selected" : item.kind === "finish" && mode.id !== SECURITY_TEST
      ? "Chat session"
      : item.provider?.trim()
        ? labelOf(item.provider.trim())
        : mode.provider?.trim()
          ? `${labelOf(mode.provider.trim())} (mode default)`
          : "Chat provider";
    const model = item.kind === "jev" ? "" : item.model?.trim() || (!item.provider?.trim() && item.kind !== "finish" ? mode.model?.trim() : "");
    const route = outgoing.length
      ? " -> " + outgoing.map((entry) => {
          const target = mode.graph.nodes.find((candidate) => candidate.id === entry.to)?.title ?? entry.to;
          return entry.when === "always" ? target : `${target} [${entry.when}]`;
        }).join(", ")
      : "";
    lines.push(`[${item.kind}] ${item.title} (${provider}${model ? ` / ${model}` : ""})${route}`);
  }
  return lines.join("\n");
}

export function modeBadges(mode: ModeDefinition): string[] {
  const badges: string[] = [];
  if (mode.permission === "read-project-strict") badges.push("Read only");
  if (engineOf(mode) !== "turn") badges.push("Multi-step");
  if (mode.graph.nodes.some((item) => item.provider) || mode.provider) badges.push("Mixed providers");
  if (mode.graph.nodes.some((item) => item.model) || mode.model) badges.push("Mixed models");
  if (!mode.builtin) badges.push("Custom");
  if (mode.hidden) badges.push("Hidden");
  if (mode.id !== SECURITY_TEST && isSimpleMode(mode)) badges.push("Bare prompt");
  return badges;
}

export function validateMode(mode: ModeDefinition, taken: readonly string[] = []): string | null {
  if (mode.id === SECURITY_TEST) return securityProblem(mode);
  if (!mode.id || slugModeId(mode.id) !== mode.id) return "Use a short id with letters, numbers and hyphens.";
  if (!mode.builtin && isBuiltinMode(mode.id)) return "That id is reserved for a built-in mode.";
  if (taken.includes(mode.id)) return "Another mode already uses that id.";
  if (!mode.label.trim()) return "Enter a name.";
  if (mode.graph.nodes.length === 0) return "Add at least one step.";
  if (mode.graph.nodes.length > 16) return "A mode can have at most 16 steps.";
  const ids = new Set(mode.graph.nodes.map((item) => item.id));
  if (ids.size !== mode.graph.nodes.length) return "Each step needs a unique id.";
  if (mode.graph.edges.some((item) => !ids.has(item.from) || !ids.has(item.to))) return "A connection points at a missing step.";
  const incoming = new Map(mode.graph.nodes.map((item) => [item.id, 0]));
  for (const item of mode.graph.edges) incoming.set(item.to, (incoming.get(item.to) ?? 0) + 1);
  const ready = [...incoming.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  const routers = mode.graph.nodes.filter(item => item.kind === "jev");
  if (routers.length) {
    if (routers.length !== 1 || ready.length !== 1 || ready[0] !== routers[0].id ||
        mode.graph.nodes.some(item => item.kind === "engine") ||
        !mode.graph.nodes.some(item => item.kind === "finish") ||
        mode.graph.edges.some(edge => edge.from === routers[0].id && edge.when !== "always")) {
      return "Use one Jev router as the only entry, with Always connections and a Finish step.";
    }
  }
  let seen = 0;
  while (ready.length) {
    const id = ready.pop()!;
    seen += 1;
    for (const item of mode.graph.edges.filter((edge) => edge.from === id)) {
      const next = (incoming.get(item.to) ?? 1) - 1;
      incoming.set(item.to, next);
      if (next === 0) ready.push(item.to);
    }
  }
  if (seen !== mode.graph.nodes.length) return "Mode steps must form a flowchart without loops.";
  return null;
}

export function blankTurnMode(id: string, label: string): ModeDefinition {
  return normalizeMode({
    id,
    label,
    hint: "A custom single-turn mode.",
    builtin: false,
    permission: "inherit",
    context: FULL_CONTEXT,
    graph: turnGraph("Work on the user's request in this turn, within the granted permissions."),
  });
}

export function sequenceMode(id: string, label: string): ModeDefinition {
  return normalizeMode({
    id,
    label,
    hint: "A custom multi-step mode.",
    builtin: false,
    permission: "inherit",
    context: FULL_CONTEXT,
    graph: {
      nodes: [
        node({ id: "research", kind: "turn", title: "Research", isolate: true, permission: "read-project-strict", instruction: "Inspect the relevant code. Do not edit. Return findings." }),
        node({ id: "act", kind: "turn", title: "Act", isolate: true, instruction: "Use the research findings and complete the request." }),
        node({ id: "finish", kind: "finish", title: "Finish", instruction: "Review the work and give one final response." }),
      ],
      edges: [edge("research", "act"), edge("act", "finish")],
    },
  });
}

export function multiProviderMode(id: string, label: string, providers: readonly string[] = []): ModeDefinition {
  const first = providers[0] ?? null;
  const second = providers[1] ?? providers[0] ?? null;
  return normalizeMode({
    id,
    label,
    hint: "Run multiple providers in parallel, then synthesize one final answer.",
    builtin: false,
    permission: "inherit",
    context: FULL_CONTEXT,
    graph: {
      nodes: [
        node({ id: "parallel", kind: "parallel", title: "Parallel split", instruction: "Fan out the request to specialist agents." }),
        node({ id: "agent-a", kind: "turn", title: first ? `${first} pass` : "Agent A", provider: first, isolate: true, permission: "read-project-strict", instruction: "Analyze the codebase independently and return your concrete proposal and risks." }),
        node({ id: "agent-b", kind: "review", title: second ? `${second} critique` : "Agent B", provider: second, isolate: true, permission: "read-project-strict", instruction: "Inspect the codebase independently and flag edge cases, alternatives, and potential regressions." }),
        node({ id: "join", kind: "join", title: "Collect", instruction: "Gather all specialist reports." }),
        node({ id: "finish", kind: "finish", title: "Synthesize", instruction: "Compare the specialist reports against the real files, carry out any requested edits, and give one unified reply." }),
      ],
      edges: [
        edge("parallel", "agent-a"),
        edge("parallel", "agent-b"),
        edge("agent-a", "join"),
        edge("agent-b", "join"),
        edge("join", "finish"),
      ],
    },
  });
}

export function reviewLoopMode(id: string, label: string, workProvider: string | null = null, reviewProvider: string | null = null): ModeDefinition {
  return normalizeMode({
    id,
    label,
    hint: "Implement with one agent, review read-only with another, and fix before finishing.",
    builtin: false,
    permission: "inherit",
    context: FULL_CONTEXT,
    graph: {
      nodes: [
        node({ id: "implement", kind: "turn", title: "Implement", provider: workProvider, isolate: true, instruction: "Inspect the codebase and implement the requested changes." }),
        node({ id: "review", kind: "review", title: "Cross-review", provider: reviewProvider, isolate: true, permission: "read-project-strict", instruction: "Review the actual diff for bugs, edge cases, and regressions. Start your reply with FIX if changes are needed." }),
        node({ id: "fix", kind: "turn", title: "Fix findings", provider: workProvider, isolate: true, instruction: "Address only the reviewed findings and re-verify." }),
        node({ id: "finish", kind: "finish", title: "Finish", instruction: "Verify the final workspace state and report the actual changes and checks." }),
      ],
      edges: [
        edge("implement", "review"),
        edge("review", "fix", "on-fix"),
        edge("review", "finish", "always"),
        edge("fix", "finish"),
      ],
    },
  });
}

export function cloneAsCustom(source: ModeDefinition, id: string, label: string): ModeDefinition {
  const copy = cloneMode(source);
  if (source.id === SECURITY_TEST) copy.tools = [];
  copy.id = id;
  copy.label = label;
  copy.builtin = false;
  copy.hidden = false;
  copy.slash = undefined;
  if (engineOf(copy) === "cheap" || engineOf(copy) === "swarm") {
    copy.graph.nodes = copy.graph.nodes.filter((item) => item.kind !== "engine");
    copy.graph.edges = copy.graph.edges.filter((item) => item.from !== "engine" && item.to !== "engine");
    const first = copy.graph.nodes[0];
    if (first) copy.graph.edges = copy.graph.edges.filter((item) => item.to !== first.id || item.from !== "engine");
  }
  return normalizeMode(copy);
}
