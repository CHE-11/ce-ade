import { useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { ChatModeState, ChatModeTab, ChatModelChoice } from "../../../../types/git";
import { THINKING_LEVELS } from "@/lib/agent-models";
import { createChatSession } from "@/lib/stores/ai-chat";
import { blankTab } from "@/lib/stores/chat-mode";

type Session = ReturnType<typeof createChatSession>;

export function arenaProblem(choices: ChatModelChoice[]) {
  if (choices.length < 2 || choices.some(choice => !choice.model.trim())) return "Choose a model for each row.";
  const pairs = new Set(choices.map(({ model, thinking }) => JSON.stringify([model.trim(), thinking])));
  if (pairs.size !== choices.length) return "Use a different model or thinking level for each row.";
  return null;
}

export function useChatArena(
  state: ChatModeState,
  set: Dispatch<SetStateAction<ChatModeState>>,
  sessions: Map<string, Session>,
  selectTool: (id: string | null) => void,
  openDraft?: (name: string) => string | undefined,
  openTab?: (key: string) => void,
) {
  // A pending send lives only in memory. Restoring tabs must never replay a request.
  const pending = useRef<string[]>([]);
  useLayoutEffect(() => {
    // Both the active and background stores must have their tab subscriptions
    // before send() starts changing phase, attachments and conversation ID.
    for (const key of pending.current.splice(0)) {
      if (state.tabs.some(tab => tab.key === key)) void sessions.get(key)?.useAiChat.getState().send({ askOnly: true });
    }
  }, [state.tabs, sessions]);

  return (key: string) => {
    const source = sessions.get(key);
    if (!source || pending.current.length) return;
    const chat = source.useAiChat.getState();
    const choices = chat.tabOptions.arena;
    if (!choices || arenaProblem(choices) || chat.phase !== "idle" || chat.importing || chat.openingId || chat.rewinding ||
        (!chat.draft.trim() && !chat.attachments.length)) return;
    const tabs = choices.map(({ model, thinking }): ChatModeTab => {
      const level = THINKING_LEVELS.find(item => item.id === thinking)?.label ?? "Default";
      const tab = blankTab(chat.project);
      const options = { model: model.trim(), thinking, fast: false };
      const attachments = chat.attachments.map(item => ({ ...item }));
      const session = createChatSession(source.chatFolder, !source.chatFolder, openDraft);
      session.useAiChat.setState({
        project: chat.project, draft: chat.draft, attachments, tabOptions: options,
        models: chat.models, status: chat.status, editFiles: false,
      });
      sessions.set(tab.key, session);
      return { ...tab, options, draft: chat.draft, attachments, arenaLabel: `${model.split("/").at(-1)} · ${level}` };
    });
    pending.current = tabs.map(tab => tab.key);
    selectTool(null);
    if (openTab) for (const tab of [...tabs].reverse()) openTab(tab.key);
    set(current => ({ ...current, tabs: [...current.tabs, ...tabs], active: tabs[0].key }));
  };
}
