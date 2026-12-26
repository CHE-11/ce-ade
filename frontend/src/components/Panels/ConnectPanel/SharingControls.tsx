import { Combobox } from "@/components/Combobox";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { Button } from "../../Button";
import { cn } from "@/lib/cn";
import { useState } from "react";
import { type Source, type SharingProps } from "../../../../../companion/src/components/Hosted";
import type { Access } from "../../../../../companion/src/lib/catalog";
import { useProjects } from "@/lib/stores/projects";
import { useSettings } from "@/lib/stores/settings";
import { sessionKey, useAgents } from "@/lib/stores/agents";
import { desktopBridge } from "@/lib/companion/desktop";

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

export function observe(refresh:()=>void) {
  const stops=[useAgents.subscribe(refresh),useProjects.subscribe(refresh),useSettings.subscribe(refresh)];
  return ()=>stops.forEach(stop=>stop());
}
export const bridge = desktopBridge;

export function connectSources() {
  return {
    "Agent Chat": agent,
  };
}

const permissions = {
  send: "Send prompts",
  create: "Start chats and create or switch worktrees",
  decide: "Answer questions and approve actions",
  stop: "Stop running chats",
  archive: "Archive chats",
};
const permissionKeys = Object.keys(permissions) as (keyof Access)[];
const consequences: Record<keyof Access, string> = {
  send: "Devices can run prompts in shared chats.",
  create: "Includes sending prompts and changing the active worktree.",
  decide: "Devices can authorize actions awaiting your approval.",
  stop: "Devices can interrupt an agent response.",
  archive: "Devices can close idle chats. You can reopen them from desktop history.",
};
const field = "w-full min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5";
const action = "rounded px-2 py-1.5 hover:bg-zinc-700/40 disabled:opacity-50";

export function sharingSummary(grant?: SharingProps["grant"], detailed = false) {
  if (!grant) return "Sharing off";
  if (!grant.access) return "Active chat · " + (grant.remote ? "Prompts enabled" : "Read only");
  const projects = grant.scope?.projects;
  const scope = Array.isArray(projects) ? projects.length + (projects.length === 1 ? " project" : " projects") : "All projects";
  const allowed = permissionKeys.filter(k => grant.access?.[k]);
  const summary = detailed ? allowed.map(k => permissions[k]).join(", ") : allowed.length + (allowed.length === 1 ? " permission" : " permissions");
  return scope + " · " + (allowed.length ? summary : "Read only");
}

export function SharingControls({ grant, busy, sources, device, save }: SharingProps) {
  const projects = useProjects(s => s.projects).filter(p => p.localPath && p.path);
  const initial = grant?.scope?.projects;
  const [mode, setMode] = useState(grant && !grant.access ? "chat" : Array.isArray(initial) ? "selected" : "all");
  const [selected, select] = useState<string[]>(Array.isArray(initial) ? initial : []);
  const [query, search] = useState("");
  const [access, allow] = useState<Access>(grant?.access ?? {send:false, create:false, decide:false});
  const surface = "Agent Chat";
  const [remote, setRemote] = useState(grant?.remote ?? false);
  const [error, warn] = useState("");
  const [preparing, prepare] = useState(false);
  const shown = projects.filter(p => (p.name + " " + p.path).toLowerCase().includes(query.trim().toLowerCase()));
  const ids = projects.filter(p => selected.includes(p.id)).map(p => p.id);
  const single = mode === "chat";
  const activeChat = useAgents(state => {
    if (!single) return;
    const {agent, name} = state.active;
    const chat = state.states[sessionKey(agent, name)];
    if (state.project && chat?.recordId && !chat.synced && chat.items.length)
      return JSON.stringify([state.project, agent, chat.recordId]);
  });
  const invalid = single ? !activeChat : mode === "selected" && !ids.length;
  const savedMode = grant && !grant.access ? "chat" : Array.isArray(initial) ? "selected" : "all";
  const changed = !grant || mode !== savedMode || (single
    ? remote !== grant.remote || activeChat !== grant.identity
    : permissionKeys.some(k => !!access[k] !== !!grant.access?.[k])
      || (Array.isArray(initial) && (ids.length !== initial.length || ids.some(id => !initial.includes(id)))));
  function cancel() {
    setMode(savedMode);
    select(Array.isArray(initial) ? initial : []);
    allow(grant?.access ?? {send:false, create:false, decide:false});
    setRemote(grant?.remote ?? false);
    search("");
    warn("");
  }
  async function apply() {
    warn("");
    if (!single) {
      const scope = {projects: mode === "all" ? "all" as const : ids};
      const label = mode === "all" ? "All projects" : ids.length + " selected";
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
    <details id="connect-sharing" className="group border-t border-zinc-800">
      <summary id="connect-sharing-label" className="flex cursor-pointer list-none items-center gap-2 rounded py-3 hover:bg-zinc-800/50 focus-visible:outline-sky-500">
        <ShieldCheck size={16} className="shrink-0 text-zinc-400"/>
        <span id="sharing-status" className="min-w-0 flex-1">
          <span id="sharing-current" className="block font-medium">Sharing</span>
          <span id="sharing-summary" role="status" className="block text-zinc-400">{grant ? sharingSummary(grant) : "Off · Set up sharing"}</span>
        </span>
        <ChevronRight size={14} className="shrink-0 text-zinc-400 group-open:rotate-90"/>
      </summary>
      <fieldset id="sharing" disabled={busy || preparing} className="grid min-w-0 gap-3 pb-3 text-xs">
      <label id="sharing-scope-label" className="grid gap-1.5 font-medium">Share
        <Combobox id="sharing-scope" className="w-full" value={mode} onValueChange={picked => {setMode(picked); warn("");}}>
          <option id="sharing-all" value="all">All projects ({projects.length})</option>
          <option id="sharing-selected" value="selected">Selected projects</option>
          <option id="sharing-chat" value="chat">One active project chat</option>
        </Combobox>
      </label>
      {single ? <>
        <p id="sharing-chat-note" className="text-zinc-400">{activeChat
          ? "Shares the conversation open in Agent Chat when you apply. Keep it active to sync."
          : "Open a saved conversation in Agent Chat first."}</p>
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
              {shown.map(p => <label id={"share-row-"+p.id} key={p.id} className={cn("flex min-w-0 cursor-pointer items-center gap-2 rounded px-1 py-1.5 hover:bg-zinc-700/30 focus-within:bg-zinc-700/30", selected.includes(p.id) && "bg-zinc-800/50")}>
                <input id={"share-project-"+p.id} type="checkbox" checked={selected.includes(p.id)} onChange={e => select(e.target.checked ? [...selected,p.id] : selected.filter(id => id !== p.id))}/>
                <span id={"share-name-"+p.id} className="group/path min-w-0 truncate" title={p.path} tabIndex={0}>{p.name || p.path}
                  <small id={"share-path-"+p.id} className="block truncate text-zinc-400 group-focus-within/path:whitespace-normal">{p.path}</small>
                </span>
              </label>)}
            </div>
          </div>}
        <div id="sharing-permissions" className="grid gap-2 border-t border-zinc-700/60 pt-3">
          <span id="sharing-mobile" className="font-medium">Device permissions</span>
          {permissionKeys.map(k => <label id={"sharing-label-"+k} key={k} className="flex items-start gap-2">
            <input id={"sharing-"+k} type="checkbox" className="mt-0.5" checked={!!access[k]} onChange={e => {
              const checked = e.target.checked;
              allow({...access, [k]:checked, ...(k === "create" && checked ? {send:true} : k === "send" && !checked ? {create:false} : {})});
            }}/>
            <span id={"sharing-description-"+k}>{permissions[k]}
              <span id={"sharing-impact-"+k} className="block text-zinc-400">{consequences[k]}</span>
            </span>
          </label>)}
        </div>
      </>}
      <p id="sharing-note" className="leading-4 text-zinc-400">Paired devices can read shared project chats, questions and plans. Stop sharing to end live updates.</p>
      {error && <p id="sharing-error" role="alert">{error}</p>}
      <div id="sharing-actions" className="flex flex-wrap gap-2">
        <Button id="sharing-apply" size="sm" variant="primary" disabled={invalid || !changed} onClick={() => void apply()}>
          {busy || preparing ? "Updating…" : single ? "Share active chat" : grant ? "Apply changes" : mode === "all" ? "Share all projects" : "Share selected"}
        </Button>
        <Button id="sharing-cancel" size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
      </div>
      {grant && <Button id="sharing-stop" size="sm" variant="ghost" className="justify-self-start text-red-400" onClick={() => void save()}>Stop sharing</Button>}
      </fieldset>
    </details>
  );
}
