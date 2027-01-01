type PermissionToolItem = { kind: "tool"; title: string; status: string; rawInput?: unknown };

export type PermissionTranscriptItem = PermissionToolItem | { kind: string };

export type RoutablePermissionRequest = {
  turnId: string | null;
  requestId: string;
  project?: string | null;
  agent?: string | null;
  session?: string | null;
  source?: "acp" | "task";
  toolCall: { title?: string; kind?: string; rawInput?: unknown } | null;
  prompt: string;
};

function projectPathKey(path: string): string {
  const slashed = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const nodeWin =
    typeof globalThis !== "undefined" &&
    (globalThis as { process?: { platform?: string } }).process?.platform === "win32";
  const windows = nodeWin || (typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent));
  return windows ? slashed.toLowerCase() : slashed;
}

function sameProjectPath(left: string, right: string): boolean {
  return projectPathKey(left) === projectPathKey(right);
}

function matchesTaskToolName(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const lower = value.trim().toLowerCase();
  if (!lower) return false;
  return (
    lower === "run_task" ||
    lower === "tasks" ||
    lower.endsWith(":run_task") ||
    lower.endsWith("__run_task") ||
    lower.endsWith(".run_task") ||
    lower.endsWith("/run_task")
  );
}

export function isTaskRunTool(item: PermissionTranscriptItem): boolean {
  if (item.kind !== "tool" || !("title" in item)) return false;
  if (matchesTaskToolName(item.title)) return true;
  if (!item.rawInput || typeof item.rawInput !== "object") return false;
  const input = item.rawInput as Record<string, unknown>;
  return (
    matchesTaskToolName(input.name) ||
    matchesTaskToolName(input.toolName) ||
    matchesTaskToolName(input.server)
  );
}

export function permissionForSession<T extends RoutablePermissionRequest>(
  pending: Record<string, T>,
  params: {
    project: string | null;
    agent: string;
    sessionName: string;
    turnId: string | null;
    active: { agent: string; name: string };
    items?: readonly PermissionTranscriptItem[];
  },
): T | null {
  const list = Object.values(pending);
  if (list.length === 0) return null;

  if (params.turnId) {
    const exactTurn = list.find((item) => item.turnId === params.turnId);
    if (exactTurn) return exactTurn;
  }

  if (params.project) {
    const exactTarget = list.find(
      (item) =>
        item.project &&
        sameProjectPath(item.project, params.project!) &&
        item.agent === params.agent &&
        item.session === params.sessionName,
    );
    if (exactTarget) return exactTarget;
  }

  const hasPendingTaskTool = Boolean(
    params.items?.some(
      (item) =>
        item.kind === "tool" &&
        "status" in item &&
        (item.status === "pending" || item.status === "in_progress") &&
        isTaskRunTool(item),
    ),
  );
  const isActiveSession = params.active.agent === params.agent && params.active.name === params.sessionName;

  const unrouted = list.find(
    (item) =>
      item.turnId === null &&
      !(item.agent && item.session) &&
      (!item.project || !params.project || sameProjectPath(item.project, params.project)) &&
      (hasPendingTaskTool || isActiveSession),
  );
  return unrouted ?? null;
}

/** True when the matching agent transcript is on screen. */
export function watchingPermissionTurn(
  turnId: string | null | undefined,
  query: (selector: string) => unknown = (selector) =>
    typeof document === "undefined" ? null : document.querySelector(selector),
) {
  if (!turnId) return false;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(turnId) : turnId.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return Boolean(query(`[data-visible-agent-turn="${escaped}"]`));
}

/** Companion push payload for a tool or terminal-task approval. */
export function companionApprovalDetail(
  project: string | null | undefined,
  agent: string | null | undefined,
  session: string | null | undefined,
) {
  if (!project || !agent || !session) return null;
  return { project, agent, session, event: "approval" as const };
}
