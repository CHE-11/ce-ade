import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import type { AiChatSummary, ChatModeTab } from "../../../../types/git";
import { fileName } from "@/lib/paths";
import type { createChatSession } from "@/lib/stores/ai-chat";

type Session = ReturnType<typeof createChatSession>;
type Scope = "managed" | "local";
export type ChatQuestion = {
  id: string;
  prompt: string;
  source: string;
  path?: string;
  model: string;
  status: "Running" | "Finished" | "Failed" | "Stopped";
  open: () => void;
};

export const useChatQuestions = create<Record<Scope, ChatQuestion[]>>(() => ({ managed: [], local: [] }));

// Only observe the open tabs while the dashboard is mounted. A restored tab may
// have a history summary but no live session until its first activation.
export function usePublishChatQuestions(
  scope: Scope, tabs: ChatModeTab[], sessions: ReadonlyMap<string, Session>,
  show: (() => void) | undefined, activate: (key: string) => void,
  history?: Record<string, AiChatSummary[]>,
) {
  // Workspace callbacks change on unrelated renders. Keep the tab subscriptions stable.
  const actions = useRef({ show, activate });
  useLayoutEffect(() => { actions.current = { show, activate }; }, [show, activate]);
  const enabled = Boolean(show);
  useLayoutEffect(() => {
    if (!enabled) return;
    const publish = () => {
      const rows: ChatQuestion[] = [];
      for (const tab of tabs) {
        const chat = sessions.get(tab.key)?.useAiChat.getState();
        const running = chat && chat.phase !== "idle";
        const saved = !chat?.conversation && tab.id ? history?.[tab.project]?.find(row => row.id === tab.id) : undefined;
        const conversation = chat?.conversation ?? saved;
        if (!running && !conversation?.unread) continue;
        const path = scope === "local" ? tab.project.replace(/^standalone:/, "") : undefined;
        const prompt = chat?.sendingDraft?.trim()
          || chat?.conversation?.messages.slice().reverse().find(item => item.role === "user")?.text.trim()
          || conversation?.title || "Attachment";
        rows.push({
          id: scope + "-" + tab.key, path, prompt,
          source: path ? "Local · " + fileName(path) : "Managed",
          model: tab.arenaLabel || (chat?.phase === "preparing" ? chat.tabOptions.model : conversation?.model) || "",
          status: running ? "Running" : chat?.replyOutcome === "error" ? "Failed"
            : chat?.replyOutcome === "cancelled" ? "Stopped" : "Finished",
          open: () => {
            const { activate, show } = actions.current;
            if (!show) return;
            activate(tab.key);
            show();
          },
        });
      }
      useChatQuestions.setState({ [scope]: rows });
    };
    publish();
    const stops = tabs.map(tab => sessions.get(tab.key)?.useAiChat.subscribe((next, prev) => {
      if (next.phase !== prev.phase || next.conversation !== prev.conversation) publish();
    }));
    return () => {
      stops.forEach(stop => stop?.());
      useChatQuestions.setState({ [scope]: [] });
    };
  }, [scope, tabs, sessions, enabled, history]);
}
