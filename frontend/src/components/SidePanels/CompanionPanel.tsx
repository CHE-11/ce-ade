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

function SyncHelp({id}: {id: string}) {
  const command = "block select-text whitespace-pre-wrap rounded bg-current/5 px-2 py-1 font-mono";
  return (
    <div id={id} className="space-y-2 px-3 pt-3 text-xs leading-5 [overflow-wrap:anywhere]">
      <p id={id+"-intro"}>Sync needs a trusted Companion server, a separate token for each device and one encryption key shared by both.</p>
      <details id={id+"-steps"}>
        <summary id={id+"-title"} className="cursor-pointer rounded font-medium hover:underline focus-visible:outline-2">
          Set up your first sync
        </summary>
        <ol id={id+"-list"} className="mt-2 list-decimal space-y-2 pl-4">
          <li id={id+"-server"}>
            Ask your server administrator for the Companion address and device tokens. If you host it yourself, expand the instructions below.
            <details id={id+"-hosting"} className="mt-1">
              <summary id={id+"-hosting-title"} className="cursor-pointer rounded font-medium hover:underline focus-visible:outline-2">Host and enroll devices</summary>
              <p id={id+"-install"}>In the companion folder, run pnpm install --frozen-lockfile and set DATABASE_URL to a private PostgreSQL database. Enroll both devices under the same account (here, personal). Use unique device names.</p>
              <code id={id+"-enroll"} className={command}>{"pnpm enroll personal office desktop\npnpm enroll personal phone mobile"}</code>
              <p id={id+"-deploy"}>Save each token privately when it appears. Each is shown once. Run pnpm build then pnpm start and serve the app over HTTPS.</p>
            </details>
          </li>
          <li id={id+"-key"}>
            For a new account, run this once on a trusted device with Node.js. Back up the key and transfer it securely to your phone. For an existing account, reuse its key.
            <code id={id+"-generate"} className={command}>{`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`}</code>
          </li>
          <li id={id+"-connect"}>
            Enter the HTTPS address without a path or trailing slash, the desktop token and the shared key below. The token and key must be different, each with 64 lowercase hexadecimal characters. Connect, then open a saved chat and choose its Share button.
          </li>
          <li id={id+"-phone"}>
            On your phone, open the same address, connect with the mobile token and the same key, then select the desktop and chat title. Keep ce-ade running with that chat active. Only allow queued prompts if you want the phone to run prompts in that chat.
          </li>
        </ol>
      </details>
    </div>
  );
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
  const id = mode ? "hosted-companion-mode" : "hosted-companion";
  return <div id={id} ref={panel} data-companion-panel className="min-h-0 flex-1 overflow-auto text-sm">
    {getCurrentWindow().label === "main" ? <SyncHelp id={id+"-help"} /> : "Open Companion in the main desktop window."}
  </div>;
}
