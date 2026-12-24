import type { ChatListItem } from "../../Agent/SavedTranscripts";
import { chatLabel } from "../../../lib/agent-summary";
import type { ProjectsTreeView } from "./projects-tree-view";

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function recentFirst(a: ChatListItem, b: ChatListItem) {
  // New drafts have no last-use timestamp yet.
  return (b.lastUsedAt ?? "\uffff").localeCompare(a.lastUsedAt ?? "\uffff");
}

/** Sort only the freshly filtered session arrays owned by the tree. */
export function orderProjectChats<T extends { name: string; sessions: ChatListItem[] }>(
  shown: T[],
  { agents, chatSort, runningFirst }: Pick<ProjectsTreeView, "agents" | "chatSort" | "runningFirst">,
  rank: (agent: string, session: ChatListItem) => number,
  tabs: readonly { agent: string; session: string }[],
) {
  const positions = new Map<string, number>();
  if (chatSort === "tab") {
    for (const { agent, session } of tabs) {
      const key = agent + "\0" + session;
      if (!positions.has(key)) positions.set(key, positions.size);
    }
  }
  const position = (agent: string, session: ChatListItem) =>
    positions.get(agent + "\0" + session.name) ?? positions.size;
  const compare = (agentA: string, a: ChatListItem, agentB: string, b: ChatListItem) => {
    if (runningFirst) {
      const difference = rank(agentA, a) - rank(agentB, b);
      if (difference) return difference;
    }
    switch (chatSort) {
      case "tab": return position(agentA, a) - position(agentB, b) || recentFirst(a, b);
      case "name": return names.compare(chatLabel(a), chatLabel(b));
      case "nameDesc": return names.compare(chatLabel(b), chatLabel(a));
      case "recent": return recentFirst(a, b);
      // Older saved transcripts only have a last-use timestamp.
      case "creation": return (b.createdAt ?? b.lastUsedAt ?? "\uffff")
        .localeCompare(a.createdAt ?? a.lastUsedAt ?? "\uffff");
    }
  };
  for (const { name, sessions } of shown) {
    if (agents === "provider") {
      sessions.sort((a, b) => compare(name, a, name, b));
    }
  }
  const flatChats = shown.flatMap(agent => agent.sessions.map(session => ({ agentName: agent.name, session })));
  if (agents === "flat") {
    flatChats.sort((a, b) => compare(a.agentName, a.session, b.agentName, b.session));
  }
  return { shown, flatChats };
}
