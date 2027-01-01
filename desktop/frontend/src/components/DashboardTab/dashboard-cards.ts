import type { AgentActivityKind } from "../../lib/agent-activity";
import type { RepoStatus } from "../../../../types/git";
import type { DashboardBoardGroup, DashboardBoardSort } from "./dashboard-view";

export type DashboardCard = {
  key: string;
  projectId: string;
  projectPath: string;
  projectName: string;
  agent: string;
  agentLabel: string;
  session: string;
  /** Saved record behind the chat. Empty until one exists, and then nothing can be sent to it from here. */
  recordId: string;
  title: string;
  /** When the chat was last used, or `null` when that was never saved. */
  lastUsed: number | null;
  model: string;
  thinking: string | null;
  draft: boolean;
  kind: AgentActivityKind;
  /** What a failure came from, so dismissing it hides only that one. */
  cause: object | string | null;
  label: string;
  detail: string | null;
  approval: boolean;
  question: boolean;
  plan: boolean;
  reviewId: string | null;
  permissionRequestId: string | null;
  permissionTitle: string | null;
};

export type DashboardBoardColumn = {
  id: string;
  label: string;
  cards: DashboardCard[];
};

export type DashboardStatusBreakdown = {
  waiting: number;
  running: number;
  failure: number;
  idle: number;
  total: number;
};

export const STATUS_COLUMNS = [
  { id: "waiting", label: "Waiting for you" },
  { id: "running", label: "Running" },
  { id: "failure", label: "Failures" },
  { id: "idle", label: "Idle" },
] as const;

export function cardWaiting(card: Pick<DashboardCard, "approval" | "question" | "plan" | "kind">) {
  return card.approval || card.question || card.plan || card.kind === "attention";
}

export function statusColumnId(card: Pick<DashboardCard, "approval" | "question" | "plan" | "kind">) {
  if (cardWaiting(card)) return "waiting";
  if (card.kind === "running") return "running";
  if (card.kind === "failure") return "failure";
  return "idle";
}

export function sortBoardCards(cards: readonly DashboardCard[], sort: DashboardBoardSort): DashboardCard[] {
  const urgency = (card: DashboardCard) => {
    if (card.permissionRequestId) return 0;
    if (card.approval) return 1;
    if (card.question) return 2;
    if (card.plan) return 3;
    if (card.kind === "attention") return 4;
    if (card.kind === "failure") return 5;
    if (card.kind === "running") return 6;
    return 7;
  };
  const copy = [...cards];
  if (sort === "recent") {
    return copy.sort((left, right) =>
      (right.lastUsed ?? 0) - (left.lastUsed ?? 0)
      || urgency(left) - urgency(right)
      || left.title.localeCompare(right.title, undefined, { sensitivity: "base" }));
  }
  if (sort === "title") {
    return copy.sort((left, right) =>
      left.title.localeCompare(right.title, undefined, { sensitivity: "base" })
      || urgency(left) - urgency(right));
  }
  return copy.sort((left, right) =>
    urgency(left) - urgency(right)
    || (right.lastUsed ?? 0) - (left.lastUsed ?? 0)
    || left.title.localeCompare(right.title, undefined, { sensitivity: "base" }));
}

export function groupBoardCards(
  cards: DashboardCard[],
  group: DashboardBoardGroup,
  projects: { id: string; name: string }[],
  sort?: DashboardBoardSort,
): DashboardBoardColumn[] {
  const ordered = sort ? sortBoardCards(cards, sort) : cards;
  if (group === "status") {
    return STATUS_COLUMNS.map((column) => ({
      ...column,
      cards: ordered.filter((card) => statusColumnId(card) === column.id),
    }));
  }
  if (group === "project") {
    return projects.map((project) => ({
      id: project.id,
      label: project.name,
      cards: ordered.filter((card) => card.projectId === project.id),
    }));
  }
  const providers = [...new Set(ordered.map((card) => card.agent))].sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: "base" }),
  );
  return providers.map((agent) => {
    const grouped = ordered.filter((card) => card.agent === agent);
    return {
      id: agent,
      label: grouped[0]?.agentLabel || agent,
      cards: grouped,
    };
  });
}

export function dashboardCounts(cards: DashboardCard[], dirtyProjects: number) {
  return {
    waiting: cards.filter(cardWaiting).length,
    running: cards.filter((card) => card.kind === "running" && !cardWaiting(card)).length,
    failure: cards.filter((card) => card.kind === "failure" && !cardWaiting(card)).length,
    dirty: dirtyProjects,
    chats: cards.length,
  };
}

export function statusBreakdown(cards: DashboardCard[]): DashboardStatusBreakdown {
  const waiting = cards.filter(cardWaiting).length;
  const running = cards.filter((card) => card.kind === "running" && !cardWaiting(card)).length;
  const failure = cards.filter((card) => card.kind === "failure" && !cardWaiting(card)).length;
  return {
    waiting,
    running,
    failure,
    idle: Math.max(0, cards.length - waiting - running - failure),
    total: cards.length,
  };
}

export function attentionCards(cards: DashboardCard[]) {
  return cards.filter((card) => cardWaiting(card) || card.kind === "failure");
}

export function inboxCards(cards: DashboardCard[]) {
  const rank = (card: DashboardCard) => {
    if (card.permissionRequestId) return 0;
    if (card.approval) return 1;
    if (card.question) return 2;
    if (card.plan) return 3;
    if (card.kind === "attention") return 4;
    if (card.kind === "failure") return 5;
    if (card.kind === "running") return 6;
    return 7;
  };
  return cards
    .filter((card) => cardWaiting(card) || card.kind === "failure" || card.kind === "running")
    .sort((left, right) => rank(left) - rank(right) || left.title.localeCompare(right.title, undefined, { sensitivity: "base" }));
}

export function inboxGroups(cards: DashboardCard[]) {
  const inbox = inboxCards(cards);
  return [
    { id: "waiting", label: "Needs you", cards: inbox.filter(cardWaiting) },
    { id: "running", label: "Running", cards: inbox.filter((card) => card.kind === "running" && !cardWaiting(card)) },
    { id: "failure", label: "Failed", cards: inbox.filter((card) => card.kind === "failure" && !cardWaiting(card)) },
  ];
}

export function dashboardGroups(cards: DashboardCard[]) {
  const ranked = [...cards].sort((left, right) => {
    const rank = (card: DashboardCard) => {
      if (card.permissionRequestId) return 0;
      if (card.approval) return 1;
      if (card.question) return 2;
      if (card.plan) return 3;
      if (card.kind === "attention") return 4;
      if (card.kind === "failure") return 5;
      if (card.kind === "running") return 6;
      return 7;
    };
    return rank(left) - rank(right) || left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
  });
  return [
    { id: "waiting", label: "Needs you", cards: ranked.filter(cardWaiting) },
    { id: "running", label: "Running", cards: ranked.filter((card) => card.kind === "running" && !cardWaiting(card)) },
    { id: "failure", label: "Failed", cards: ranked.filter((card) => card.kind === "failure" && !cardWaiting(card)) },
    { id: "idle", label: "Idle", cards: ranked.filter((card) => !cardWaiting(card) && card.kind !== "running" && card.kind !== "failure") },
  ];
}

export function providerSummary(cards: DashboardCard[]) {
  const rows = new Map<string, { agent: string; label: string; chats: number; models: string[] }>();
  for (const card of cards) {
    const current = rows.get(card.agent) ?? { agent: card.agent, label: card.agentLabel || card.agent, chats: 0, models: [] };
    current.chats += 1;
    const model = card.model.trim();
    if (model && !current.models.includes(model)) current.models.push(model);
    rows.set(card.agent, current);
  }
  return [...rows.values()].sort((left, right) => left.label.localeCompare(right.label, undefined, { sensitivity: "base" }));
}

export function gitChangeTotal(git: RepoStatus | undefined) {
  if (!git || git.error) return 0;
  return git.staged + git.unstaged + git.untracked;
}

export function cardActionLabel(card: DashboardCard) {
  if (card.permissionRequestId || card.approval) return "Review";
  if (card.question) return "Reply";
  if (card.plan) return "Review plan";
  if (card.kind === "failure") return "Investigate";
  if (card.kind === "running") return "Stop";
  return "Open";
}

export function cardStatusLabel(card: DashboardCard) {
  if (card.draft) return "Draft";
  if (card.permissionRequestId || card.approval) return "Needs approval";
  if (card.question) return "Needs a reply";
  if (card.plan) return "Plan ready";
  return card.label;
}

const newest = (left: DashboardCard, right: DashboardCard) =>
  (right.lastUsed ?? 0) - (left.lastUsed ?? 0) || left.title.localeCompare(right.title, undefined, { sensitivity: "base" });

/** The Overview below the queue. A chat with a waiting request is already in the queue, so it is not repeated. */
export function overviewSections(cards: readonly DashboardCard[]) {
  const rest = cards.filter((card) => !card.approval && !card.question);
  const place = (card: DashboardCard) => card.plan || card.kind === "attention" || card.kind === "failure" ? "ready"
    : card.kind === "running" ? "running" : "recent";
  const rank = (card: DashboardCard) => card.kind === "failure" ? 0 : card.plan ? 1 : 2;
  return {
    ready: rest.filter((card) => place(card) === "ready").sort((left, right) => rank(left) - rank(right) || newest(left, right)),
    running: rest.filter((card) => place(card) === "running").sort((left, right) => left.title.localeCompare(right.title, undefined, { sensitivity: "base" })),
    recent: rest.filter((card) => place(card) === "recent").sort(newest),
  };
}

export function matchesQuery(needle: string, ...values: (string | null | undefined)[]) {
  return !needle || values.some((value) => value?.toLowerCase().includes(needle));
}
