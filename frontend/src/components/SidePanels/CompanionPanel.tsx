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
import { desktopBridge } from "@/lib/companion/desktop";
let currentMode: Session | undefined;
let openModes: Map<string,Session> | undefined;
const bridge = () => desktopBridge(() => Array.from(openModes?.values() ?? []));
export function useCompanionSession(session?: Session, modes?: Map<string,Session>) {
  useLayoutEffect(() => {
    currentMode = session;
    openModes = modes;
    return () => { if (currentMode === session) { currentMode = undefined; openModes = undefined; } };
  }, [session,modes]);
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
  return <Hosted sources={companionSources()} vault={hostedEnrollment} bridge={bridge}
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
              <div id={id+"-guide"} className="mt-2 space-y-2">
                <p id={id+"-database"} className="font-medium">Connect to DigitalOcean PostgreSQL</p>
                <p id={id+"-install"}>In Databases, open your cluster and find Connection Details. Copy the connection string and download the CA certificate. Add the Companion app or Droplet as a trusted source.</p>
                <p id={id+"-certificate"}>Save the CA as ca-certificate.crt in the deployed companion folder. Use your database credentials, host, port and database name below. Replace any existing sslmode with verify-full.</p>
                <code id={id+"-url"} className={command}>postgresql://USER:PASSWORD@HOST:25060/DB?sslmode=verify-full&amp;sslrootcert=./ca-certificate.crt</code>
                <p id={id+"-tokens"}>Choose one hosting option. The first enrollment creates the tables. Use one account (personal here) and unique device names. Save each token privately as it appears. Each is shown only once.</p>
                <details id={id+"-droplet"} className="space-y-1">
                  <summary id={id+"-droplet-title"} className="cursor-pointer rounded font-medium hover:underline focus-visible:outline-2">Droplet or self-managed server</summary>
                  <p id={id+"-env"}>SSH into the server and open the companion folder. Create .env.local with the line below, replacing YOUR_URL with the full connection string. Keep this file out of Git.</p>
                  <code id={id+"-env-example"} className={command}>{'DATABASE_URL="YOUR_URL"'}</code>
                  <p id={id+"-deploy"}>Install dependencies, enroll both devices and start the production server behind an HTTPS reverse proxy.</p>
                  <code id={id+"-droplet-commands"} className={command}>{"pnpm install --frozen-lockfile\nnode --env-file=.env.local scripts/enroll.mjs personal office desktop\nnode --env-file=.env.local scripts/enroll.mjs personal phone mobile\npnpm build\npnpm start"}</code>
                </details>
                <details id={id+"-platform"} className="space-y-1">
                  <summary id={id+"-platform-title"} className="cursor-pointer rounded font-medium hover:underline focus-visible:outline-2">DigitalOcean App Platform</summary>
                  <p id={id+"-service"}>Deploy companion as a web service. Include the CA file in the deployment. Use pnpm build to build and pnpm start to run.</p>
                  <p id={id+"-runtime"}>In the app’s Settings, select the service and edit Environment Variables. Add DATABASE_URL with the full connection string as its value. Select runtime scope and Encrypt, then save.</p>
                  <p id={id+"-console"}>After deployment, open the service’s Console and run both commands.</p>
                  <code id={id+"-enroll"} className={command}>{"pnpm enroll personal office desktop\npnpm enroll personal phone mobile"}</code>
                </details>
                <p id={id+"-address"}>Use the web app’s HTTPS address (for example, https://companion.example.com) on both devices. Keep DATABASE_URL on the server.</p>
              </div>
            </details>
          </li>
          <li id={id+"-key"}>
            For a new account, run this once on a trusted device with Node.js. Back up the key and transfer it securely to your phone. For an existing account, reuse its key.
            <code id={id+"-generate"} className={command}>{`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`}</code>
          </li>
          <li id={id+"-connect"}>
            Enter the HTTPS address without a path or trailing slash, the desktop token and the shared key below. The token and key must be different, each with 64 lowercase hexadecimal characters. Connect, then choose Share all projects or open a saved chat to share just that conversation.
          </li>
          <li id={id+"-phone"}>
            On your phone, open the same address, connect with the mobile token and the same key, then select a project or AI Chat. Keep ce-ade running. Single-chat sharing also needs the original chat active. Enable only the remote actions you want enrolled devices to perform.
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
