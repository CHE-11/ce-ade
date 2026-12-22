import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { hostedEnrollment } from "@/lib/git-client";
import { Hosted, type Source } from "../../../../companion/src/components/Hosted";
import { sessionKey, useAgents } from "@/lib/stores/agents";
import { defaultChat } from "@/lib/stores/ai-chat";

function agent(): Source | undefined {
  const state = useAgents.getState();
  const { agent, name } = state.active;
  const key = sessionKey(agent, name);
  const chat = state.states[key];
  if (!state.project || !chat?.recordId || chat.synced || !chat.items.length) return;
  const attached = state.attachments[key];
  return {
    identity: JSON.stringify([state.project, agent, chat.recordId]),
    chat: {
      surface: "Agent Chat", title: name,
      messages: chat.items.flatMap(item => item.kind === "user" || item.kind === "message"
        ? [{role: item.kind === "user" ? "You" : agent, text: item.text}] : []),
    },
    send: chat.running || chat.queue.length || attached?.context.length || attached?.media.length ? undefined : text => {
      state.send(text, {agent, session: name});
      return true;
    },
  };
}

function ai(session: typeof defaultChat, surface: string): Source | undefined {
  const state = session.useAiChat.getState();
  const chat = state.conversation;
  if (!chat || chat.project !== state.project || state.openingId) return;
  return {
    identity: JSON.stringify([session.chatFolder, state.project, chat.id]),
    chat: {surface, title: chat.title, messages: chat.messages.map(({role,text}) => ({role,text}))},
    send: state.phase !== "idle" || state.draft || state.attachments.length || state.importing || state.rewinding || state.turnId ? undefined : text => {
      state.setDraft(text);
      void session.useAiChat.getState().send();
      return true;
    },
  };
}

type Session = typeof defaultChat;
let currentMode: Session | undefined;
export function useCompanionSession(session?: Session) {
  useLayoutEffect(() => {
    currentMode = session;
    return () => { if (currentMode === session) currentMode = undefined; };
  }, [session]);
}

export function companionSources() {
  return {
    "Agent Chat": agent,
    "AI Chat": () => ai(defaultChat, "AI Chat"),
    "Chat Mode": () => currentMode && ai(currentMode, "Chat Mode"),
  };
}

// Keep polling owned by the main workbench. Panels only host its controls.
export function CompanionRuntime() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const locate = () => setTarget(Array.from(document.querySelectorAll<HTMLElement>("[data-companion-panel]"))
      .find(panel => panel.getClientRects().length > 0) ?? null);
    locate();
    window.addEventListener("companion-panel", locate);
    return () => window.removeEventListener("companion-panel", locate);
  }, []);
  if (getCurrentWindow().label !== "main") return null;
  return <Hosted sources={companionSources()} vault={hostedEnrollment}
    render={view => target ? createPortal(view, target) : null} />;
}

export function CompanionPanel({mode}: {mode?: typeof defaultChat}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const notify = () => window.dispatchEvent(new Event("companion-panel"));
    const observer = new ResizeObserver(notify);
    if (panel.current) observer.observe(panel.current);
    notify();
    return () => { observer.disconnect(); queueMicrotask(notify); };
  }, []);
  return <div ref={panel} data-companion-panel id={mode ? "hosted-companion-mode" : "hosted-companion"} className="min-h-0 flex-1 overflow-auto text-sm">
    {getCurrentWindow().label !== "main" && "Open Companion in the main desktop window."}
  </div>;
}
