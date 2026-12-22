import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { hostedEnrollment } from "@/lib/git-client";
import { Hosted, type Source, type SharingProps } from "../../../../../companion/src/components/Hosted";
import type { Access } from "../../../../../companion/src/lib/catalog";
import { useProjects } from "@/lib/stores/projects";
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
  return <Hosted sources={companionSources()} vault={hostedEnrollment} bridge={bridge} sharing={SharingControls}
    setupHelp={target && <SyncHelp id={target.id+"-help"} />}
    render={view => target ? createPortal(view, target) : null} />;
}

const permissions = {
  send: "Send prompts",
  create: "Start new chats",
  decide: "Answer questions and approve actions",
  stop: "Stop running chats",
};
const permissionKeys = Object.keys(permissions) as (keyof Access)[];
const field = "w-full min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5";
const action = "rounded px-2 py-1.5 hover:bg-zinc-700/40 disabled:opacity-50";

export function SharingControls({ grant, busy, sources, device, save }: SharingProps) {
  const projects = useProjects(s => s.projects).filter(p => p.localPath && p.path);
  const initial = grant?.scope?.projects;
  const [mode, setMode] = useState(grant && !grant.access ? "chat" : Array.isArray(initial) ? "selected" : "all");
  const [selected, select] = useState<string[]>(Array.isArray(initial) ? initial : []);
  const [query, search] = useState("");
  const [ai, includeAi] = useState(grant?.scope?.ai ?? !!grant?.access);
  const [access, allow] = useState<Access>(grant?.access ?? {send:false, create:false, decide:false});
  const [surface, choose] = useState(grant && !grant.access ? grant.label : "Agent Chat");
  const [remote, setRemote] = useState(grant?.remote ?? false);
  const [error, warn] = useState("");
  const [preparing, prepare] = useState(false);
  const shown = projects.filter(p => (p.name + " " + p.path).toLowerCase().includes(query.trim().toLowerCase()));
  const ids = projects.filter(p => selected.includes(p.id)).map(p => p.id);
  const single = mode === "chat";
  const invalid = mode === "selected" && !ids.length && !ai;
  async function apply() {
    warn("");
    if (!single) {
      const scope = {projects: mode === "all" ? "all" as const : ids, ai};
      const label = mode === "all" ? "All projects" : ids.length ? ids.length + " selected" : "AI Chat only";
      await save({label, scope, identity:"catalog", thread:grant?.access ? grant.thread : crypto.randomUUID(), remote:false, access});
      return;
    }
    const source = sources[surface]?.();
    if (!source) return warn("Open a saved conversation in " + surface + " first.");
    prepare(true);
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([device, surface, source.identity])));
      const key = "hosted.thread." + Array.from(new Uint8Array(digest)).join(".");
      const thread = localStorage.getItem(key) ?? crypto.randomUUID();
      localStorage.setItem(key, thread);
      await save({label:surface, identity:source.identity, thread, remote});
    } catch {
      warn("Could not prepare this chat. Check desktop storage and retry.");
    } finally { prepare(false); }
  }
  return (
    <fieldset id="sharing" disabled={busy || preparing} className="grid min-w-0 gap-3 text-xs">
      <div id="sharing-status" className="flex items-center justify-between gap-2 border-y border-zinc-700/60 py-2">
        <div id="sharing-summary" role="status">
          <div id="sharing-current" className="font-medium">{grant ? "Sharing · " + grant.label : "Sharing off"}</div>
          {grant && <div id="sharing-actions" className="mt-1 text-zinc-400">
            {grant.access ? [(!grant.scope || grant.scope.ai) && grant.label !== "AI Chat only" && "AI Chat",
              permissionKeys.filter(k => grant.access?.[k]).join(", ") || "Read only"].filter(Boolean).join(" · ")
              : grant.remote ? "Prompts enabled" : "Read only"}
          </div>}
        </div>
        {grant && <button id="sharing-stop" className={action + " shrink-0 text-red-400"} onClick={() => void save()}>Stop sharing</button>}
      </div>
      <label id="sharing-scope-label" className="grid gap-1.5 font-medium">Share
        <select id="sharing-scope" className={field} value={mode} onChange={e => {setMode(e.target.value); warn("");}}>
          <option id="sharing-all" value="all">All projects ({projects.length})</option>
          <option id="sharing-selected" value="selected">Selected projects</option>
          <option id="sharing-chat" value="chat">One active chat</option>
        </select>
      </label>
      {single ? <>
        <select id="sharing-surface" aria-label="Active chat source" className={field} value={surface} onChange={e => choose(e.target.value)}>
          {Object.keys(sources).map((name, i) => <option id={"sharing-source-"+i} key={name}>{name}</option>)}
        </select>
        <p id="sharing-chat-note" className="text-zinc-400">Shares the conversation open in {surface} when you apply. Keep it active to sync.</p>
        <label id="sharing-remote-label" className="flex items-center gap-2">
          <input id="sharing-remote" type="checkbox" checked={remote} onChange={e => setRemote(e.target.checked)}/> Allow prompts in this chat
        </label>
      </> : <>
        {mode === "all" ? <p id="sharing-future" className="text-zinc-400">Includes future projects on this desktop.</p> :
          <div id="sharing-picker" className="grid min-w-0 gap-1">
            <input id="sharing-search" type="search" aria-label="Filter projects" placeholder="Find a project" className={field} value={query} onChange={e => search(e.target.value)}/>
            <div id="sharing-bulk" className="flex flex-wrap items-center">
              <span id="sharing-count" className="mr-auto text-zinc-400">{ids.length} selected</span>
              <button id="sharing-select-all" className={action} onClick={() => select([...new Set([...ids, ...shown.map(p => p.id)])])}>{query ? "Select matches" : "Select all"}</button>
              <button id="sharing-clear" className={action} onClick={() => select([])}>Clear all</button>
            </div>
            <div id="sharing-projects" className="max-h-48 overflow-auto">
              {!shown.length && <p id="sharing-empty">{projects.length ? "No matching projects." : "Open a local project to share it."}</p>}
              {shown.map(p => <label id={"share-row-"+p.id} key={p.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 hover:bg-zinc-700/30 focus-within:bg-zinc-700/30">
                <input id={"share-project-"+p.id} type="checkbox" checked={selected.includes(p.id)} onChange={e => select(e.target.checked ? [...selected,p.id] : selected.filter(id => id !== p.id))}/>
                <span id={"share-name-"+p.id} className="min-w-0 truncate" title={p.path}>{p.name || p.path}
                  <small id={"share-path-"+p.id} className="block truncate text-zinc-400">{p.path}</small>
                </span>
              </label>)}
            </div>
          </div>}
        <label id="sharing-ai-label" className="flex items-center gap-2">
          <input id="sharing-ai" type="checkbox" checked={ai} onChange={e => includeAi(e.target.checked)}/> Include AI Chat (Chat Mode)
        </label>
        <div id="sharing-permissions" className="grid gap-2 border-t border-zinc-700/60 pt-3">
          <span id="sharing-mobile" className="font-medium">Mobile actions</span>
          {permissionKeys.map(k => <label id={"sharing-label-"+k} key={k} className="flex items-center gap-2">
            <input id={"sharing-"+k} type="checkbox" checked={!!access[k]} onChange={e => {
              const checked = e.target.checked;
              allow({...access, [k]:checked, ...(k === "create" && checked ? {send:true} : k === "send" && !checked ? {create:false} : {})});
            }}/>{permissions[k]}
          </label>)}
        </div>
      </>}
      <p id="sharing-note" className="leading-4 text-zinc-400">Enrolled devices can read shared chats, questions and plans. Copies remain on the server after sharing stops.</p>
      {error && <p id="sharing-error" role="alert">{error}</p>}
      <button id="sharing-apply" className="rounded bg-sky-600 px-2 py-2 font-medium text-white hover:brightness-110 disabled:opacity-50" disabled={invalid} onClick={() => void apply()}>
        {busy || preparing ? "Updating…" : single ? "Share active chat" : grant ? "Apply changes" : mode === "all" ? "Share all projects" : ids.length ? "Share selected projects" : ai ? "Share AI Chat" : "Select projects to share"}
      </button>
    </fieldset>
  );
}

function SyncHelp({id}: {id: string}) {
  const command = "block select-text whitespace-pre-wrap rounded bg-current/5 px-2 py-1 font-mono";
  return (
    <div id={id} className="text-xs leading-5 [overflow-wrap:anywhere]">
      <details id={id+"-steps"}>
        <summary id={id+"-title"} className="cursor-pointer rounded font-medium hover:underline focus-visible:outline-2">
          Connection and setup help
        </summary>
        <p id={id+"-intro"}>Sync needs a trusted Companion server, a separate token for each device and one encryption key shared by both.</p>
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
            Enter the HTTPS address without a path or trailing slash, the desktop token and the shared key. The token and key must be different, each with 64 lowercase hexadecimal characters. Connect, then share all projects, selected projects or one active chat.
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
  return <div id={id} ref={panel} data-companion-panel className="flex min-h-0 flex-1 flex-col overflow-auto text-sm [&>section]:shrink-0">
    {getCurrentWindow().label !== "main" && "Open Companion in the main desktop window."}
  </div>;
}
