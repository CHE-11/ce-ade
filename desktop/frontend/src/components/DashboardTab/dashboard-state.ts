import { create } from "zustand";
import { gatewayErrorText, generateApprovalReview, generateBrief } from "../../lib/ai-chat-gateway";
import { APPROVAL_ASK_INSTRUCTIONS, approvalAskPrompt, approvalCommand, approvalReviewError, collectApprovalScripts } from "../../lib/approval-ask";
import { useAgents, type AgentPermissionRequest } from "../../lib/stores/agents";
import { toastError } from "../../lib/stores/toasts";
import { clearFilters, type Filters } from "./dashboard-filter";
import { BRIEF_INSTRUCTIONS, briefPrompt, parseBrief, type Brief, type BriefRow } from "./brief";

export type Verdict = "safe" | "unsafe" | "unclear";
export type ApprovalCheck =
  | { status: "busy" }
  | { status: "done"; verdict: Verdict | null; text: string; model: string }
  | { status: "error"; message: string };

export type BriefStatus =
  | { status: "idle" }
  | { status: "busy"; model: string }
  | { status: "done"; model: string; brief: Brief; at: number }
  | { status: "error"; message: string };

type DashboardState = Filters & {
  /** Chat rows opened in place, by card key. */
  open: Record<string, boolean>;
  /** Replies typed but not sent, by card key. */
  replies: Record<string, string>;
  /** AI checks of waiting commands, by request ID. */
  checks: Record<string, ApprovalCheck>;
  brief: BriefStatus;
  /** What caused each failure the user dismissed, by card key. A new failure has a new cause, so it shows again. */
  dismissed: Record<string, FailureCause>;
  /** Multi-selected chat rows for bulk triage, by card key. */
  selectedKeys: Record<string, boolean>;
  /** Card currently opened in the Board slide-over inspector drawer. */
  boardInspectKey: string | null;
  /** Preferred project pre-filled into Quick Launch when triggered from a project row. */
  quickLaunchProjectId: string | null;
};

export type FailureCause = object | string;

/** Scroll position of each view. */
export const scrollTops = new Map<string, number>();

/** Kept outside the tab, which is removed while another tab is open. Typed replies and finished checks must survive that. */
export const useDashboardState = create<DashboardState>(() => ({
  ...clearFilters,
  open: {},
  replies: {},
  checks: {},
  brief: { status: "idle" },
  dismissed: {},
  selectedKeys: {},
  boardInspectKey: null,
  quickLaunchProjectId: null,
}));

const set = useDashboardState.setState;

export function toggleCard(key: string, open: boolean) {
  set((state) => ({ open: { ...state.open, [key]: open } }));
}

export function typeReply(key: string, text: string) {
  set((state) => ({ replies: { ...state.replies, [key]: text } }));
}

export function dismissFailure(key: string, cause: FailureCause) {
  set((state) => ({ dismissed: { ...state.dismissed, [key]: cause } }));
}

export function toggleSelectCard(key: string, selected?: boolean) {
  set((state) => {
    const next = { ...state.selectedKeys };
    const value = selected ?? !next[key];
    if (value) next[key] = true;
    else delete next[key];
    return { selectedKeys: next };
  });
}

export function clearSelection() {
  set({ selectedKeys: {} });
}

export function setBoardInspect(key: string | null) {
  set({ boardInspectKey: key });
}

export function setQuickLaunchProject(projectId: string | null) {
  set({ quickLaunchProjectId: projectId });
}

/** The verdict word the review was asked to start with. `null` when the model put it another way. */
export function verdictOf(text: string): Verdict | null {
  const match = /\bverdict\b[^a-z]*(unsafe|safe|unclear)\b/i.exec(text);
  return match ? match[1].toLowerCase() as Verdict : null;
}

const checks = new Map<string, AbortController>();

function saveCheck(id: string, check: ApprovalCheck | null) {
  set((state) => {
    const next = { ...state.checks };
    if (check) next[id] = check;
    else delete next[id];
    return { checks: next };
  });
}

export function reportApprovalError(message: string) {
  toastError(message, "AI approval check failed");
}

/** Asks the approval model whether a waiting request is safe. It runs only when the user asks for it. */
export async function checkApproval(request: AgentPermissionRequest, question: string, model: string, thinking: string) {
  const id = request.requestId;
  checks.get(id)?.abort();
  const controller = new AbortController();
  checks.set(id, controller);
  saveCheck(id, { status: "busy" });
  try {
    const command = approvalCommand(request);
    // A relative script path means nothing without a folder to start from.
    const scripts = request.project ? await collectApprovalScripts(command.command, command.cwd, request.project, command.full) : [];
    if (controller.signal.aborted) return;
    const text = await generateApprovalReview(model, thinking, approvalAskPrompt({ ...command, question, scripts }), APPROVAL_ASK_INSTRUCTIONS, controller.signal);
    if (!controller.signal.aborted) saveCheck(id, { status: "done", verdict: verdictOf(text), text, model });
  } catch (caught) {
    // Only a cancellation we initiated is silent. The gateway can also abort on timeout.
    if (controller.signal.aborted) return;
    const message = approvalReviewError(caught);
    saveCheck(id, { status: "error", message });
    reportApprovalError(message);
  } finally {
    if (checks.get(id) === controller) checks.delete(id);
  }
}

// An answered request needs no review. Stop paying for one that is still running.
useAgents.subscribe(({ pendingPermissions }, previous) => {
  if (pendingPermissions === previous.pendingPermissions) return;
  for (const [id, controller] of checks) if (!pendingPermissions[id]) controller.abort();
  const stale = Object.keys(useDashboardState.getState().checks).filter((id) => !pendingPermissions[id]);
  // Keep the text while the answered card is still on screen. The queue clears it when the card goes.
  for (const id of stale) if (useDashboardState.getState().checks[id]?.status === "busy") saveCheck(id, null);
});

export function forgetCheck(id: string) {
  if (useDashboardState.getState().checks[id]) saveCheck(id, null);
}

/** Drops reviews of requests that were answered and are no longer on screen. */
export function pruneChecks(shown: ReadonlySet<string>) {
  const { pendingPermissions } = useAgents.getState();
  for (const id of Object.keys(useDashboardState.getState().checks)) if (!shown.has(id) && !pendingPermissions[id]) forgetCheck(id);
}

let briefing: AbortController | null = null;

/** Sends names and states, and nothing else, to the Focus model for a short summary. */
export async function requestBrief(rows: BriefRow[], model: string) {
  briefing?.abort();
  const controller = new AbortController();
  briefing = controller;
  set({ brief: { status: "busy", model } });
  try {
    const raw = await generateBrief(model, BRIEF_INSTRUCTIONS, briefPrompt(rows), controller.signal);
    if (controller.signal.aborted) return;
    const brief = parseBrief(raw, rows);
    set({ brief: brief ? { status: "done", model, brief, at: Date.now() } : { status: "error", message: "The model did not return a usable brief. Try again or choose another model." } });
  } catch (caught) {
    if (!controller.signal.aborted) set({ brief: { status: "error", message: gatewayErrorText(caught) } });
  }
}

export function closeBrief() {
  briefing?.abort();
  briefing = null;
  set({ brief: { status: "idle" } });
}
