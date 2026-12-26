import type { AgentActivityKind } from "../../../lib/agent-activity";
import type { RepoStatus } from "../../../../../types/git";
import type { ProjectsBoardGroup } from "./projects-tab-view";

export type ProjectsTabCard = {
  key: string;
  projectId: string;
  projectPath: string;
  projectName: string;
  agent: string;
  agentLabel: string;
  session: string;
  title: string;
  model: string;
  thinking: string | null;
  draft: boolean;
  kind: AgentActivityKind;
  label: string;
  detail: string | null;
  approval: boolean;
  question: boolean;
  plan: boolean;
  permissionTurnId: string | null;
  permissionRequestId: string | null;
  permissionTitle: string | null;
};

export type ProjectsBoardColumn = {
  id: string;
  label: string;
  cards: ProjectsTabCard[];
};

export type ProjectsStatusBreakdown = {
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

export function cardWaiting(card: Pick<ProjectsTabCard, "approval" | "question" | "plan" | "kind">) {
  return card.approval || card.question || card.plan || card.kind === "attention";
}

export function statusColumnId(card: Pick<ProjectsTabCard, "approval" | "question" | "plan" | "kind">) {
  if (cardWaiting(card)) return "waiting";
  if (card.kind === "running") return "running";
  if (card.kind === "failure") return "failure";
  return "idle";
}

export function groupBoardCards(
  cards: ProjectsTabCard[],
  group: ProjectsBoardGroup,
  projects: { id: string; name: string }[],
): ProjectsBoardColumn[] {
  if (group === "status") {
    return STATUS_COLUMNS.map((column) => ({
      ...column,
      cards: cards.filter((card) => statusColumnId(card) === column.id),
    }));
  }
  if (group === "project") {
    return projects.map((project) => ({
      id: project.id,
      label: project.name,
      cards: cards.filter((card) => card.projectId === project.id),
    }));
  }
  const providers = [...new Set(cards.map((card) => card.agent))].sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: "base" }),
  );
  return providers.map((agent) => {
    const grouped = cards.filter((card) => card.agent === agent);
    return {
      id: agent,
      label: grouped[0]?.agentLabel || agent,
      cards: grouped,
    };
  });
}

export function dashboardCounts(cards: ProjectsTabCard[], dirtyProjects: number) {
  return {
    waiting: cards.filter(cardWaiting).length,
    running: cards.filter((card) => card.kind === "running" && !cardWaiting(card)).length,
    failure: cards.filter((card) => card.kind === "failure" && !cardWaiting(card)).length,
    dirty: dirtyProjects,
    chats: cards.length,
  };
}

export function statusBreakdown(cards: ProjectsTabCard[]): ProjectsStatusBreakdown {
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

export function attentionCards(cards: ProjectsTabCard[]) {
  return cards.filter((card) => cardWaiting(card) || card.kind === "failure");
}

export function inboxCards(cards: ProjectsTabCard[]) {
  const rank = (card: ProjectsTabCard) => {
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

export function inboxGroups(cards: ProjectsTabCard[]) {
  const inbox = inboxCards(cards);
  return [
    { id: "waiting", label: "Needs you", cards: inbox.filter(cardWaiting) },
    { id: "running", label: "Running", cards: inbox.filter((card) => card.kind === "running" && !cardWaiting(card)) },
    { id: "failure", label: "Failed", cards: inbox.filter((card) => card.kind === "failure" && !cardWaiting(card)) },
  ];
}

export function dashboardGroups(cards: ProjectsTabCard[]) {
  const ranked = [...cards].sort((left, right) => {
    const rank = (card: ProjectsTabCard) => {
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

export function providerSummary(cards: ProjectsTabCard[]) {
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

export function cardActionLabel(card: ProjectsTabCard) {
  if (card.permissionRequestId || card.approval) return "Approve";
  if (card.question) return "Reply";
  if (card.plan) return "Review plan";
  if (card.kind === "failure") return "Investigate";
  if (card.kind === "running") return "Stop";
  return "Open";
}

export function cardStatusLabel(card: ProjectsTabCard) {
  if (card.draft) return "Draft";
  if (card.permissionRequestId || card.approval) return "Needs approval";
  if (card.question) return "Needs a reply";
  if (card.plan) return "Plan ready";
  return card.label;
}
