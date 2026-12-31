import { memo, useRef, useState } from "react";
import { ChatWorktree } from "./ChatWorktree";
import { BookOpen, Bot, Folder, FolderOpen, FolderPlus, Plus, Search, X } from "lucide-react";
import { chatProjects, includeProjects, saveChatProjects, scopeKey, useProjectScopeRevision } from "../../lib/chat-projects";
import { sameProject } from "../../lib/paths";
import { useProjects } from "../../lib/stores/projects";
import { useSettings } from "../../lib/stores/settings";

export const ChatProjects = memo(function ChatProjects({ draft, getDraft, id, project, agent, session, recordId, running, readOnly }: {
  draft?: string; getDraft?: () => string; id: string; project: string; agent: string; session: string; recordId: string | null; running: boolean; readOnly: boolean;
}) {
  useProjectScopeRevision();
  const projects = useProjects(s => s.projects);
  const mode = useSettings(s => readOnly ? "read-project-strict" : s.agents.permissionMode);
  const locked = mode === "read-project-strict" || mode === "full-access";
  const primary = projects.find(p => p.localPath && sameProject(p.path, project));
  const key = scopeKey(project, agent, session);
  const rows = chatProjects(key);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!primary && !rows.length) return null;
  const available = projects.filter(p => p.localPath && !sameProject(project, p.path) &&
    !rows.some(row => row.id === p.id || sameProject(row.path, p.path)) &&
    (p.name + " " + p.path).toLowerCase().includes(query.trim().toLowerCase()));
  const chip = "flex h-6 min-w-0 max-w-full items-center rounded-md border border-zinc-700/70 bg-zinc-900 text-xs text-zinc-300";
  const action = "flex size-5 shrink-0 items-center justify-center rounded hover:bg-zinc-700 focus-visible:outline-sky-500 disabled:opacity-50";
  return (
    <>
      <div id={id + "-controls"} className="flex min-w-0 flex-wrap items-center justify-center gap-1">
        {rows.length > 0 && (
          <div id={id + "-primary"} className={chip} title={project} aria-label={"Primary project " + project} tabIndex={0}>
            <FolderOpen id={id + "-primary-icon"} size={13} className="mx-1.5 shrink-0" />
            <span id={id + "-name"} className="max-w-36 truncate">{primary?.name || project}</span>
            <span id={id + "-primary-label"} className="mx-1.5 text-[11px] text-zinc-400">Primary / {mode === "full-access" ? "Full access" : mode === "policy" ? "Policy" : locked ? "Read" : "Edit"}</span>
          </div>
        )}
        {rows.map((row, i) => {
          const p = projects.find(p => p.localPath && p.id === row.id && sameProject(p.path, row.path));
          const label = p?.name || "Unavailable";
          const prefix = id + "-" + i;
          const edit = locked ? mode === "full-access" : row.access === "edit";
          const hint = label + (locked ? edit ? " - Full Access overrides toggles" : " - Read Only" : edit ? " · Edit — switch to Read" : " · Read — switch to Edit") +
            (running ? " next turn" : "") + "\n" + row.path;
          return (
            <div id={prefix} key={row.id} className={chip} title={hint}>
              <button id={prefix + "-access"} type="button" disabled={!p || locked} title={hint} aria-label={hint}
                className={action} onClick={() => saveChatProjects(key, rows.map(item =>
                  item === row ? { ...item, access: edit ? "read" : "edit" } : item))}>
                {edit ? <Bot id={prefix + "-agent"} size={14} className="text-purple-400" />
                  : <BookOpen id={prefix + "-book"} size={14} className="text-green-400" />}
              </button>
              <span id={prefix + "-label"} className="mx-0.5 max-w-36 truncate">{label}</span>
              <button id={prefix + "-remove"} type="button" title={"Remove " + label} aria-label={"Remove " + label + " " + row.path}
                className={action} onClick={() => {
                  saveChatProjects(key, rows.filter(item => item !== row));
                  trigger.current?.focus();
                }}>
                <X id={prefix + "-x"} size={12} />
              </button>
            </div>
          );
        })}
        <button id={id + "-toggle"} ref={trigger} type="button" popoverTarget={id + "-panel"}
          aria-label="Add project" title="Add project"
          onClick={() => {
            const rect = trigger.current!.getBoundingClientRect();
            const style = panel.current!.style;
            style.left = Math.max(4, Math.min(rect.left, innerWidth - 344)) + "px";
            const above = rect.top >= innerHeight - rect.bottom;
            style.bottom = above ? innerHeight - rect.top + 4 + "px" : "auto";
            style.top = above ? "auto" : rect.bottom + 4 + "px";
            style.maxHeight = Math.max(rect.top, innerHeight - rect.bottom) - 8 + "px";
            setQuery("");
          }}
          className="flex h-6 items-center gap-1 rounded px-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500">
          <FolderPlus id={id + "-icon"} size={14} className="shrink-0" />Add project
        </button>
      </div>
      {primary && (
        <ChatWorktree draft={draft} getDraft={getDraft} key={key + recordId} id={id + "-worktree"} project={project} agent={agent}
          session={session} recordId={recordId} running={running} />
      )}
      <div id={id + "-panel"} ref={panel} popover="auto" aria-label="Add project"
        onToggle={event => { if (event.newState === "open") search.current?.focus(); }}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button"));
          const index = items.indexOf(document.activeElement as HTMLElement);
          items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        }}
        className="fixed inset-auto m-0 w-[340px] max-w-[96vw] overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 text-xs text-zinc-200 shadow-xl">
        <div id={id + "-filter"} className="flex items-center gap-2 border-b border-zinc-800 px-3 text-zinc-400 focus-within:text-sky-400">
          <Search id={id + "-search-icon"} size={14} />
          <input id={id + "-search"} ref={search} aria-label="Find a project" placeholder="Find a project" value={query}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                panel.current?.querySelector("button")?.click();
              }
            }}
            onChange={e => setQuery(e.target.value)} className="h-9 min-w-0 flex-1 bg-transparent text-zinc-100 outline-none" />
        </div>
        <div id={id + "-results"} className="max-h-[min(16rem,36vh)] overflow-y-auto p-1">
          {available.map(p => <button id={id + "-add-" + p.id} type="button" key={p.id} title={p.path}
            className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-sky-500"
            onClick={() => {
              includeProjects(project, agent, session, [p]);
              panel.current?.hidePopover();
              trigger.current?.focus();
            }}>
            <Folder id={id + "-folder-" + p.id} size={14} className="shrink-0 text-sky-400" />
            <span id={id + "-candidate-" + p.id} className="min-w-0 flex-1">
              <span id={id + "-candidate-name-" + p.id} className="block truncate font-medium">{p.name}</span>
              <span id={id + "-candidate-path-" + p.id} className="block truncate text-[11px] text-zinc-400 group-focus-visible:whitespace-normal group-focus-visible:break-all">{p.path}</span>
            </span>
            <Plus id={id + "-plus-" + p.id} size={13} className="shrink-0 text-zinc-400" />
          </button>)}
          {!available.length && <p id={id + "-empty"} className="p-2 text-zinc-400">No other matching local projects</p>}
        </div>
        <p id={id + "-hint"} className="border-t border-zinc-800 px-3 py-2 text-[11px] text-zinc-400">
          {locked ? mode === "full-access" ? "Full Access overrides all project toggles." : "Read Only overrides all project toggles." : "New projects start in Read. Select the book to allow edits."} {running && "Changes apply next turn. "}
          Saved toggles are preserved when protection changes.
        </p>
      </div>
    </>
  );
});
