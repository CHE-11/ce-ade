import type { ChatListItem } from "../../Agent/SavedTranscripts";
import { chatLabel } from "../../../lib/agent-summary";
import type { ChatSort, ProjectsTreeView } from "./projects-tree-view";

export type ChatOrderView = Pick<ProjectsTreeView, "agents" | "chatSort" | "runningFirst" | "manualChatOrder">;

export function projectChatKey(projectId: string, agent: string, session: string) {
  return `${projectId}:${agent}:${session}`;
}

/** A move snapshots just these siblings. Keep the slots of hidden chats and other groups. */
export function reorderChatKeys(saved: readonly string[], siblings: readonly string[], from: string, target: string, after: boolean) {
  const start = siblings.indexOf(from);
  const end = siblings.indexOf(target);
  if (start < 0 || end < 0 || start === end) return null;
  const insert = end + Number(after) - Number(start < end);
  if (start === insert) return null;
  const moved = [...siblings];
  moved.splice(start, 1);
  moved.splice(insert, 0, from);
  const visible = new Set(siblings);
  let index = 0;
  const next = saved.map(key => visible.has(key) ? moved[index++] : key);
  return next.concat(moved.slice(index));
}

export function manualPositions(view: ChatOrderView, projectId: string) {
  const order = view.chatSort === "manual" ? view.manualChatOrder?.[projectId] : undefined;
  return new Map(order?.map((key, index) => [key, index]));
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareChatSessions(sort: ChatSort, a: ChatListItem, b: ChatListItem, positionDiff: number) {
  switch (sort) {
    case "manual": // A draft without a timestamp belongs at the end of the unarranged chats.
      return positionDiff || (a.lastUsedAt ?? "\uffff").localeCompare(b.lastUsedAt ?? "\uffff");
    case "tab": return positionDiff || names.compare(chatLabel(a), chatLabel(b));
    case "name": return names.compare(chatLabel(a), chatLabel(b));
    case "nameDesc": return names.compare(chatLabel(b), chatLabel(a));
    case "recent": return (b.lastUsedAt ?? "\uffff").localeCompare(a.lastUsedAt ?? "\uffff");
    // Older saved transcripts only have a last-use timestamp.
    case "creation": return (b.createdAt ?? b.lastUsedAt ?? "\uffff")
      .localeCompare(a.createdAt ?? a.lastUsedAt ?? "\uffff");
  }
}

/** Sort only the freshly filtered session arrays owned by the tree. */
export function orderProjectChats<T extends { name: string; sessions: ChatListItem[] }>(
  shown: T[],
  view: ChatOrderView,
  rank: (agent: string, session: ChatListItem) => number,
  tabs: readonly { agent: string; session: string }[],
  projectId: string,
) {
  const { agents, chatSort, runningFirst } = view;
  const positions = manualPositions(view, projectId);
  if (chatSort === "tab") {
    for (const { agent, session } of tabs) {
      const key = projectChatKey(projectId, agent, session);
      if (!positions.has(key)) positions.set(key, positions.size);
    }
  }
  const position = (agent: string, session: ChatListItem) =>
    positions.get(projectChatKey(projectId, agent, session.name)) ?? positions.size;
  const compare = (agentA: string, a: ChatListItem, agentB: string, b: ChatListItem) => {
    if (runningFirst) {
      const difference = rank(agentA, a) - rank(agentB, b);
      if (difference) return difference;
    }
    return compareChatSessions(chatSort, a, b, positions.size ? position(agentA, a) - position(agentB, b) : 0);
  };
  for (const { name, sessions } of shown) {
    if (agents === "provider") {
      sessions.sort((a, b) => compare(name, a, name, b));
    }
  }
  const flatChats = shown.flatMap(agent => agent.sessions.map(session => ({ agentName: agent.name, session })));
  if (agents !== "provider") {
    flatChats.sort((a, b) => compare(a.agentName, a.session, b.agentName, b.session));
  }
  return { shown, flatChats };
}
