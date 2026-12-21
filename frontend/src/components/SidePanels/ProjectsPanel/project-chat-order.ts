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
) {
  const compare = (a: ChatListItem, b: ChatListItem) => {
    switch (chatSort) {
      case "name": return names.compare(chatLabel(a), chatLabel(b));
      case "recent": return recentFirst(a, b);
      case "oldest": return recentFirst(b, a);
      case "default": return 0;
    }
  };
  for (const { name, sessions } of shown) {
    if (chatSort === "default" && sessions.some(session => session.transcript)) sessions.sort(recentFirst);
    if (agents === "provider" && (runningFirst || chatSort !== "default")) {
      sessions.sort((a, b) => (runningFirst && rank(name, a) - rank(name, b)) || compare(a, b));
    }
  }
  const flatChats = shown.flatMap(agent => agent.sessions.map(session => ({ agentName: agent.name, session })));
  if (agents === "flat" && (runningFirst || chatSort !== "default")) {
    flatChats.sort((a, b) =>
      (runningFirst && rank(a.agentName, a.session) - rank(b.agentName, b.session)) || compare(a.session, b.session));
  }
  return { shown, flatChats };
}
