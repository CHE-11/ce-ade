import type { TranscriptItem } from "../stores/agents";
import { agentSessionHistory, agentSessions, newAgentSession } from "../agent-client";
import { newId } from "../paths";
import { historyItems, savedPlans, sessionKey, useAgents } from "../stores/agents";

export type ChatRef = { project: string; agent: string; session: string; recordId: string };
type Plan = NonNullable<ReturnType<typeof savedPlans>["active"]>;

/** Enough of a chat to continue it, the same amount a message from the phone app loads. */
const HISTORY = 100;

export function liveChat({ project, agent, session, recordId }: Omit<ChatRef, "recordId"> & { recordId?: string }) {
  const current = useAgents.getState().projectSessions(project)?.[sessionKey(agent, session)];
  if (recordId && current?.recordId && current.recordId !== recordId) return undefined;
  return current;
}

/** The chat's messages, from memory when they are loaded there. */
export async function chatItems(chat: ChatRef): Promise<TranscriptItem[]> {
  const live = liveChat(chat);
  if (live?.historyLoaded && live.items.length && (live.running || live.items.length >= HISTORY)) return live.items;
  return historyItems(await agentSessionHistory(chat.project, chat.agent, chat.session, HISTORY, chat.recordId));
}

/** The latest message the user sent and the reply that ended that turn. */
export function lastExchange(items: readonly TranscriptItem[]) {
  let reply = "";
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === "user") return { prompt: item.text, reply };
    if (item.kind === "message" && item.text.trim() && !reply) reply = item.text;
  }
  return { prompt: "", reply };
}

/**
 * Sends a message to a chat in any project, without opening it. With `build`, the saved plan is run instead of the text.
 * Throws with a message for the user when the chat cannot take it.
 */
export async function sendChatMessage(chat: ChatRef, text: string, options: { plan?: Plan; build?: boolean } = {}) {
  if (liveChat(chat)?.running) throw new Error("The agent is still working. Open the chat to queue a message.");
  const [items, records] = await Promise.all([chatItems(chat), agentSessions(chat.project, chat.agent)]);
  if (!records.some((record) => !record.closed && record.name === chat.session && record.recordId === chat.recordId)) {
    throw new Error("This chat is no longer available.");
  }
  if (options.plan) {
    const current = liveChat(chat)?.plan ?? savedPlans(chat.project, chat.agent, chat.session).active;
    if (!current || current.turnId !== options.plan.turnId || current.markdown !== options.plan.markdown) {
      throw new Error("The plan changed. Review it again before you continue.");
    }
  }
  const sent = useAgents.getState().remotePrompt(chat.project, chat.agent, chat.session, chat.recordId, text, items, options.plan, options.build);
  if (!sent) throw new Error("The chat could not take the message. Open it and try there.");
}

/** Starts a chat in any project and sends its first message. Returns the new chat. */
export async function startChat(project: string, agent: string, text: string): Promise<ChatRef> {
  const session = newId("chat");
  const record = await newAgentSession(project, agent, session);
  const chat = { project, agent, session, recordId: record.recordId };
  if (!useAgents.getState().remotePrompt(project, agent, session, record.recordId, text, [], undefined, false)) {
    throw new Error("The chat was created, but the message could not be sent.");
  }
  return chat;
}
