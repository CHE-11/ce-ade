import type { ChatListItem } from "../components/Agent/SavedTranscripts";
import type { SessionState } from "./stores/agents";

export type ProjectChat = ChatListItem & { draft?: boolean };
type Group = { name: string; sessions: ProjectChat[]; error: string | null };
type DraftTab = { agent: string; session: string };

export function hasNewChatDraft(text: unknown, state?: Pick<SessionState, "items" | "running" | "queue" | "rewind">) {
  return typeof text === "string" && Boolean(text.trim()) &&
    !state?.items.length && !state?.running && !state?.queue.length && !state?.rewind;
}

export function failedChatStart(state?: Pick<SessionState, "recordId" | "error">) {
  return Boolean(state?.error && !state.recordId);
}

/** A chat nobody has used yet. A name the user gave it counts as use. */
export function isUnusedChat(row: ProjectChat, state?: Pick<SessionState, "items" | "running" | "queue">) {
  return row.empty === true && !row.transcript && !row.title?.trim() && !row.requestSummary?.trim() &&
    !state?.items.length && !state?.running && !state?.queue.length;
}

/** Draft chats have never been sent. Removing one deletes it instead of archiving it. */
export function isDraftChat(row: Pick<ProjectChat, "draft">) {
  return row.draft === true;
}

/** Overlay open drafts on the sidebar only. Never put provisional rows into the session cache. */
export function withDraftChats(groups: Group[], drafts: DraftTab[], project: string): Group[] {
  if (!drafts.length) return groups;
  const merged = groups.map(group => ({ ...group, sessions: [...group.sessions] }));
  for (const { agent, session } of drafts) {
    let group = merged.find(item => item.name === agent);
    if (!group) {
      group = { name: agent, error: null, sessions: [] };
      merged.push(group);
    }
    const index = group.sessions.findIndex(row => row.name === session);
    if (index >= 0) {
      const row = group.sessions[index];
      if (!row.requestSummary && !row.transcript) group.sessions[index] = { ...row, draft: true };
    } else {
      group.sessions.unshift({
        name: session, cwd: project, recordId: "", closed: false, title: null,
        requestSummary: null, lastUsedAt: null, draft: true,
      });
    }
  }
  return merged;
}
