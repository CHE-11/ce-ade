import { ChevronDown, FilePlus2, FolderPlus, MessageSquarePlus, Paperclip, Pencil, Trash2, FileText, MessageSquare } from "lucide-react";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { UNFILED, type ChatRow } from "@/lib/stores/chat-mode";
import type { ChatModeGroup, ChatModeState, ChatModeTab, ChatProject } from "../../../../types/git";
import { cn } from "@/lib/cn";

export type Action =
  | { kind: "createProject" }
  | { kind: "createFile"; project: string }
  | { kind: "renameProject"; project: string; name: string }
  | { kind: "rename" | "delete"; id: string; name: string };

type Props = {
  visible: boolean;
  projects: ChatProject[];
  history: Record<string, ChatRow[]>;
  query: string;
  search: (value: string) => void;
  matches?: string[];
  active?: ChatModeTab;
  state: ChatModeState;
  files: Record<string, string[]>;
  file?: string;
  act: (action: Action) => void;
  select: (project: string, id?: string) => void;
  toggle: (project: string) => void;
  toggleGroup: (project: string, group: ChatModeGroup) => void;
  newChat: (project?: string) => void;
  open: (project: string, name: string) => void;
  attach: (project: string, name: string) => void;
};

type MenuAction = { label: string; icon: ReactNode; run: () => void; danger?: boolean };
type SidebarMenu = { x: number; y: number; label: string; actions: MenuAction[] };

const row = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-zinc-800";
const tool = "rounded p-1 text-zinc-500 hover:bg-zinc-700 hover:text-white";
const label = "px-2 py-2 text-[10px] font-semibold tracking-widest text-zinc-500";

function ProjectGroup({ id, title, count, expanded, toggle, action, children }: {
  id: string;
  title: string;
  count?: number;
  expanded: boolean;
  toggle: () => void;
  action: ReactNode;
  children: ReactNode;
}) {
  return <>
    <div id={`${id}-header`} className="mt-1 flex items-center gap-1">
      <h3 id={`${id}-heading`} className="min-w-0 flex-1">
        <button id={`${id}-toggle`} type="button" aria-expanded={expanded} aria-controls={`${id}-items`}
          onClick={toggle} className={cn(label, "flex w-full items-center gap-1.5 rounded text-left hover:bg-zinc-800 hover:text-zinc-200")}>
          <ChevronDown id={`${id}-arrow`} aria-hidden="true" size={12} className={cn("shrink-0", !expanded && "-rotate-90")} />
          {title}
          {count !== undefined && <span id={`${id}-count`} className="rounded-full bg-zinc-800 px-1.5 tabular-nums tracking-normal text-zinc-300">{count}</span>}
        </button>
      </h3>
      {action}
    </div>
    <div id={`${id}-items`} hidden={!expanded}>{expanded && children}</div>
  </>;
}

export function ChatModeSidebar({ visible, projects, history, query = "", search, matches, active, state, files, file, act, select, toggle, toggleGroup, newChat, open, attach }: Props) {
  const [menu, setMenu] = useState<SidebarMenu | null>(null);
  useEffect(() => { setMenu(null); }, [visible, query, state.active]);

  function showMenu(event: MouseEvent, label: string, actions: MenuAction[]) {
    if (event.defaultPrevented || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, label, actions });
  }

  function createActions(project?: string): MenuAction[] {
    return [
      { label: "New chat", icon: <MessageSquarePlus />, run: () => newChat(project) },
      project
        ? { label: "New file", icon: <FilePlus2 />, run: () => act({ kind: "createFile", project }) }
        : { label: "New project", icon: <FolderPlus />, run: () => act({ kind: "createProject" }) },
    ];
  }
  const needle = query.trim().toLowerCase();
  const ids = new Set(matches);
  const results = needle ? Object.values(history).flat()
    .filter(chat => ids.has(chat.id) || chat.title.toLowerCase().includes(needle) || chat.draft?.toLowerCase().includes(needle))
    .sort((a, b) => b.updatedAt - a.updatedAt) : [];
  function chatRow(chat: ChatRow, id: string) {
    return <div id={`history-row-${chat.id}`} key={chat.id}
      onContextMenu={event => showMenu(event, chat.title, [
        { label: "Open chat", icon: <MessageSquare />, run: () => select(id, chat.id) },
        { label: "Rename chat", icon: <Pencil />, run: () => act({ kind: "rename", id: chat.id, name: chat.title }) },
        { label: "Delete chat", icon: <Trash2 />, danger: true, run: () => act({ kind: "delete", id: chat.id, name: chat.title }) },
      ])}
      className={cn("group flex items-center rounded hover:bg-zinc-800", (active?.id ?? "draft-" + active?.key) === chat.id && "bg-sky-400/10 text-sky-300")}>
              <MessageSquare id={`chat-icon-${chat.id}`} size={12} className="ml-2 shrink-0 text-zinc-500" />
              <button id={`history-open-${chat.id}`} className="flex-1 truncate px-1 py-1.5 text-left" title={chat.title} onClick={() => select(id, chat.id)}>{chat.draft && <span id={`draft-${chat.id}`} className="mr-1 text-amber-400">Draft</span>}{chat.title}</button>
              {(["rename", "delete"] as const).map(kind => {
                const Icon = kind === "rename" ? Pencil : Trash2;
                return <button id={`history-${kind}-${chat.id}`} key={kind} aria-label={`${kind} ${chat.title}`} className={cn(tool, "opacity-0 group-hover:opacity-100 focus:opacity-100")} onClick={() => act({ kind, id: chat.id, name: chat.title })}><Icon id={`history-icon-${kind}-${chat.id}`} size={12} /></button>;
              })}
            </div>;
  }

  return <aside id="chat-sidebar" style={{ width: state.sidebar }}
    onContextMenu={event => showMenu(event, "Chat sidebar", createActions())}
    className="flex max-w-[42vw] shrink-0 flex-col gap-1 overflow-hidden border-r border-zinc-800 bg-chrome p-2 text-xs text-zinc-300">
    {visible && menu && <ContextMenu id="chat-sidebar-menu" label={menu.label} x={menu.x} y={menu.y}
      scrollParentId="chat-projects" onClose={() => setMenu(null)}>
      {menu.actions.map(action => <ContextMenuItem id={`chat-sidebar-menu-${action.label.toLowerCase().replaceAll(" ", "-")}`}
        key={action.label} label={action.label} icon={action.icon} danger={action.danger}
        onClick={() => { setMenu(null); action.run(); }} />)}
    </ContextMenu>}
    <button id="chat-new" className={cn(row, "bg-zinc-800/70 font-medium text-white")} onClick={() => newChat()}><MessageSquarePlus id="chat-new-icon" size={16} />New chat</button>
    <button id="chat-project-add" className={row} onClick={() => act({ kind: "createProject" })}><FolderPlus id="chat-project-add-icon" size={16} />New project</button>
    <input id="chat-search" type="search" placeholder="Search chats" aria-label="Search chats"
      value={query} onChange={event => search(event.target.value)}
      className="my-1 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 focus:border-sky-500" />
    <div id="chat-projects" className="min-h-0 flex-1 overflow-y-auto">
      {needle ? <>
        <h2 id="chat-results-heading" className={label}>SEARCH RESULTS</h2>
        {results.map(chat => chatRow(chat, chat.project))}
        {!results.length && <p id="chat-search-empty" className="p-2 text-zinc-500">{matches ? "No matching chats" : "Searching…"}</p>}
      </> : <>
      <h2 id="chat-projects-heading" className={label}>PROJECTS</h2>
      {projects.map(({ id, name }) => {
        const expanded = !state.collapsed.includes(id);
        const collapsedGroups = state.collapsedGroups?.[id] ?? [];
        return <section id={`chat-project-${id}`} key={id}
          onContextMenu={event => showMenu(event, name, [
            ...createActions(id),
            { label: "Rename project", icon: <Pencil />, run: () => act({ kind: "renameProject", project: id, name }) },
            { label: expanded ? "Collapse project" : "Expand project", icon: <ChevronDown />, run: () => toggle(id) },
          ])}>
          <div id={`project-head-${id}`} className={cn("flex items-center rounded-md", active?.project === id && "bg-zinc-800 text-white")}>
            <button id={`expand-${id}`} aria-label={`Expand or collapse ${name}`} aria-expanded={expanded} className={tool} onClick={() => toggle(id)}><ChevronDown id={`arrow-${id}`} className={expanded ? "" : "-rotate-90"} size={14} /></button>
            <button id={`select-${id}`} className="flex-1 truncate py-2 text-left font-medium" onClick={() => select(id)}>{name}</button>
            <button id={`rename-${id}`} aria-label={`Rename ${name}`} className={tool} onClick={() => act({ kind: "renameProject", project: id, name })}><Pencil id={`edit-${id}`} size={12} /></button>
          </div>
          {expanded && <div id={`history-${id}`} className="ml-2 border-l border-zinc-800 pl-2">
            <ProjectGroup id={`chat-group-${id}`} title="CHATS" count={history[id]?.length}
              expanded={!collapsedGroups.includes("chats")} toggle={() => toggleGroup(id, "chats")}
              action={<button id={`new-chat-${id}`} className={tool} title={`New chat in ${name}`} aria-label={`New chat in ${name}`} onClick={() => newChat(id)}><MessageSquarePlus id={`new-chat-icon-${id}`} size={13} /></button>}>
            {history[id]?.map(chat => chatRow(chat, id))}
            {history[id]?.length === 0 && <p id={`history-empty-${id}`} className="py-2 text-zinc-500">No saved chats</p>}
            </ProjectGroup>
            <ProjectGroup id={`files-group-${id}`} title="FILES" count={files[id]?.length}
              expanded={!collapsedGroups.includes("files")} toggle={() => toggleGroup(id, "files")}
              action={<button id={`chat-file-add-${id}`} title={`New file in ${name}`} aria-label={`New file in ${name}`} className={tool} onClick={() => act({ kind: "createFile", project: id })}><FilePlus2 id={`chat-file-plus-${id}`} size={14} /></button>}>
            {files[id]?.length === 0 && <p id={`chat-files-empty-${id}`} className="py-2 text-zinc-500">No files yet</p>}
            {files[id]?.map((path, i) => <div id={`chat-file-${id}-${i}`} key={path}
              onContextMenu={event => showMenu(event, path, [
                { label: "Open file", icon: <FileText />, run: () => open(id, path) },
                { label: "Attach to chat", icon: <Paperclip />, run: () => attach(id, path) },
                { label: "New file", icon: <FilePlus2 />, run: () => act({ kind: "createFile", project: id }) },
              ])}
              className={cn("flex items-center rounded hover:bg-zinc-800", active?.project === id && path === file && "bg-zinc-800 text-sky-300")}>
              <FileText id={`file-icon-${id}-${i}`} size={12} className="ml-2 shrink-0 text-zinc-500" />
              <button id={`chat-file-open-${id}-${i}`} title={path} className="flex-1 truncate px-1 py-1.5 text-left" onClick={() => open(id, path)}>{path}</button>
              <button id={`chat-file-attach-${id}-${i}`} title="Attach saved file" aria-label={`Attach ${path}`} className={tool} onClick={() => attach(id, path)}><Paperclip id={`attachment-${id}-${i}`} size={13} /></button>
            </div>)}
            </ProjectGroup>
          </div>}
        </section>;
      })}
      <h2 id="chat-recents-heading" className={cn(label, "mt-3")}>RECENTS</h2>
      {history[UNFILED]?.map(chat => chatRow(chat, UNFILED))}
      {history[UNFILED]?.length === 0 && <p id="chat-recents-empty" className="px-2 text-zinc-500">No recent chats</p>}
      </>}
    </div>
  </aside>;
}
