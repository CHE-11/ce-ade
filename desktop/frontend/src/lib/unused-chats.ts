import type { AgentSession } from "../../../types/agents";
import { projectKey, sameProject } from "./paths";
import { hasNewChatDraft, isUnusedChat, type ProjectChat } from "./project-chat-drafts";
import { composerDraftKey, savedPlans, sessionKey, useAgents } from "./stores/agents";
import { listedAgentTabs } from "./stores/editor";
import { readState, secondaryWindow } from "./workspace-state";

type ChatTab = { agent: string; session: string };

/** A chat this new may still be opening here or in another ce-ade. */
const GRACE_MS = 60 * 60_000;
/** Rust can keep a chat that is in use elsewhere. Wait before asking again. */
const RETRY_MS = 10 * 60_000;

export function isDraft(project: string, agent: string, name: string) {
  const text = readState<unknown>(composerDraftKey(project, agent, name), "");
  return hasNewChatDraft(text, useAgents.getState().projectSessions(project)?.[sessionKey(agent, name)]);
}

/** An unused chat is listed only while its tab is open or it holds something unsent. */
export function isAbandoned(project: string, agent: string, session: ProjectChat, tabs: readonly ChatTab[]) {
  const store = useAgents.getState();
  const key = sessionKey(agent, session.name);
  const chat = store.projectSessions(project)?.[key];
  if (!isUnusedChat(session, chat) || chat?.plan || savedPlans(project, agent, session.name).active) return false;
  if (tabs.some(tab => tab.agent === agent && tab.session === session.name) || isDraft(project, agent, session.name)) return false;
  const attached = store.project && sameProject(store.project, project) ? store.attachments[key] : undefined;
  return !attached?.context.length && !attached?.media.length;
}

function canDiscard(project: string, agent: string, row: AgentSession) {
  const used = Date.parse(row.lastUsedAt ?? row.createdAt ?? "");
  // An unknown date fails this comparison, so the chat stays.
  if (row.orchestratorId || !row.recordId || row.closed || !(Date.now() - used > GRACE_MS)) return false;
  const { project: open, active } = useAgents.getState();
  if (open && sameProject(open, project) && active.agent === agent && active.name === row.name) return false;
  return isAbandoned(project, agent, row, listedAgentTabs(project));
}

const running = new Map<string, Promise<boolean>>();
const kept = new Map<string, number>();

/** Deletes the chats that Projects hides because nobody ever used them. True when any are gone. */
export function discardAbandonedChats(project: string, groups: readonly { name: string; sessions: AgentSession[] }[]) {
  // Another window starts without the saved tabs, so every chat would look abandoned there.
  if (secondaryWindow()) return Promise.resolve(false);
  const key = projectKey(project);
  const current = running.get(key);
  if (current) return current;
  const job = (async () => {
    let any = false;
    for (const { name: agent, sessions } of groups) {
      const rows = sessions.filter(row => Date.now() - (kept.get(row.recordId) ?? 0) > RETRY_MS && canDiscard(project, agent, row));
      if (!rows.length) continue;
      const gone = new Set(await useAgents.getState().discardChats(project, agent, rows, row => canDiscard(project, agent, row)));
      for (const row of rows) if (!gone.has(row.name)) kept.set(row.recordId, Date.now());
      any ||= gone.size > 0;
    }
    return any;
  })().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}
