import { CircleHelp, Columns2, Copy, FolderSearch, GitCompare, GitGraph, GitPullRequest, Globe, Layers, MessageSquarePlus, Pin, PinOff, Settings, Sparkles, SquareTerminal, X, XCircle } from "lucide-react";
import { memo, useState, type MouseEvent } from "react";
import type { ShellOption } from "../../../../types/workbench";
import { useShallow } from "zustand/react/shallow";
import { TOOL_ICONS } from "../Workbench/tool-icons";
import { closeTabsGuarded, diffDocumentPath, requestNewFile } from "../../lib/editor-actions";
import { cn } from "../../lib/cn";
import { filePath } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { MAX_GROUPS, tabTitle, useEditor, type Group, type Tab } from "../../lib/stores/editor";
import { useRailDrag } from "../../lib/rail-drag";
import { startTabGesture, useTabDrag } from "../../lib/tab-drag";
import { listTerminalShells } from "../../lib/workbench-client";
import { domId, messageOf } from "../../lib/tree";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { FileIcon } from "./FileIcon";

type Props = {
  group: Group;
  focused: boolean;
  project: string;
  onReveal: (path: string) => void;
};

function TabIcon({ tab }: { tab: Tab }) {
  const id = domId("editor-tab-icon", tab.id);
  switch (tab.kind) {
    case "file":
      return <FileIcon id={id} path={tab.path} size={13} />;
    case "diff":
      return <GitCompare id={id} size={13} strokeWidth={1.75} className="shrink-0 text-amber-300" />;
    case "graph":
      return <GitGraph id={id} size={13} strokeWidth={1.75} className="shrink-0 text-violet-300" />;
    case "prs":
      return <GitPullRequest id={id} size={13} strokeWidth={1.75} className="shrink-0 text-emerald-300" />;
    case "stash":
      return <Layers id={id} size={13} strokeWidth={1.75} className="shrink-0 text-sky-300" />;
    case "settings":
      return <Settings id={id} size={13} strokeWidth={1.75} className="shrink-0 text-zinc-300" />;
    case "docs":
      return <CircleHelp id={id} size={13} strokeWidth={1.75} className="shrink-0 text-sky-300" />;
    case "agent":
      return <Sparkles id={id} size={13} strokeWidth={1.75} className="shrink-0 text-violet-300" />;
    case "browser":
      return <Globe id={id} size={13} strokeWidth={1.75} className="shrink-0 text-sky-300" />;
    case "terminal":
      return <SquareTerminal id={id} size={13} strokeWidth={1.75} className={cn("shrink-0", tab.exited ? "text-zinc-600" : "text-emerald-400")} />;
    case "view": {
      const Icon = TOOL_ICONS[tab.tool];
      return <Icon id={id} size={13} strokeWidth={1.75} className="shrink-0 text-zinc-300" />;
    }
    case "skill": {
      const Icon = TOOL_ICONS.skills;
      return <Icon id={id} size={13} strokeWidth={1.75} className="shrink-0 text-amber-300" />;
    }
  }
}

function tabPath(tab: Tab, project: string) {
  if (tab.kind === "file") return tab.path;
  if (tab.kind === "diff") return diffDocumentPath(tab, project);
  return null;
}

/** Width of the pinned browser, terminal, and new-chat controls, including the fade tabs slide under. */
const TAB_PIN_WIDTH = "7.25rem";

function revealTab(groupId: string, tabId: string) {
  const scroller = document.getElementById(`editor-tabs-scroll-${groupId}`);
  const tab = document.getElementById(domId("editor-tab", tabId));
  const pin = document.getElementById(`editor-tab-new-pin-${groupId}`);
  if (!scroller || !(tab instanceof HTMLElement)) return;
  const reserve = pin?.getBoundingClientRect().width ?? 0;
  const tabRect = tab.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const viewRight = view.right - reserve;
  if (tabRect.left < view.left) scroller.scrollLeft -= view.left - tabRect.left;
  else if (tabRect.right > viewRight) scroller.scrollLeft += tabRect.right - viewRight;
}

function addChat(group: Group) {
  const editor = useEditor.getState();
  const active = group.active ? editor.tabs[group.active] : undefined;
  const agent = active?.kind === "agent" ? active.agent : useAgents.getState().active.agent;
  const name = useAgents.getState().createSession(agent);
  if (!name) return;
  const id = useEditor.getState().openAgent(agent, name, { group: group.id });
  const show = (attempt: number) => {
    if (!document.getElementById(domId("editor-tab", id)) && attempt < 4) {
      requestAnimationFrame(() => show(attempt + 1));
      return;
    }
    revealTab(group.id, id);
  };
  requestAnimationFrame(() => show(0));
}

export const EditorTabs = memo(function EditorTabs({ group, focused, project, onReveal }: Props) {
  const tabs = useEditor((state) => state.tabs);
  const docMarks = useEditor(
    useShallow((state) => {
      const marks: Record<string, "dirty" | "deleted"> = {};
      for (const id of group.tabs) {
        const item = state.tabs[id];
        const path = item ? tabPath(item, project) : null;
        if (!path) continue;
        const doc = state.docs[path];
        if (doc?.deleted) marks[path] = "deleted";
        else if (doc?.dirty) marks[path] = "dirty";
      }
      return marks;
    }),
  );
  const groupCount = useEditor((state) => state.groups.length);
  const agentChanged = useAgents((state) => state.changed);
  const unpinned = (ids: string[]) => ids.filter((id) => !tabs[id]?.pinned);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [shellMenu, setShellMenu] = useState<{ x: number; y: number; right: number } | null>(null);
  const [shellOptions, setShellOptions] = useState<ShellOption[] | null>(null);
  const [shellError, setShellError] = useState("");
  const drag = useTabDrag();
  const rail = useRailDrag();
  const railStrip = rail?.editor?.tabGroupId === group.id ? rail.editor.dropIndex : null;
  const stripDrop = drag?.tabGroupId === group.id ? drag.dropIndex : railStrip;

  const openShellMenu = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setShellMenu({ x: rect.right, y: rect.bottom + 4, right: rect.right });
    void listTerminalShells()
      .then((options) => {
        setShellOptions(options);
        setShellError("");
      })
      .catch((caught: unknown) => {
        setShellError(messageOf(caught));
        setShellOptions((current) => (current && current.length > 0 ? current : fallbackShells()));
      });
  };

  const menuTab = menu ? tabs[menu.tabId] : null;
  const menuPath = menuTab ? tabPath(menuTab, project) : null;
  const closeMenu = () => setMenu(null);
  const run = (work: () => void) => () => {
    closeMenu();
    work();
  };

  return (
    <div
      id={`editor-tabs-${group.id}`}
      data-tab-strip={group.id}
      role="tablist"
      className={cn("editor-tabs relative flex h-9 shrink-0 items-stretch border-b border-zinc-800 bg-zinc-950", focused && "editor-tabs-focused")}
    >
      <div id={`editor-tabs-scroll-${group.id}`} className="editor-tabs-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden">
        {group.tabs.map((tabId, index) => {
          const tab = tabs[tabId];
          if (!tab) return null;
          const active = group.active === tabId;
          const path = tabPath(tab, project);
          const mark = path ? docMarks[path] : undefined;
          const dirty = mark === "dirty";
          const preview = (tab.kind === "file" || tab.kind === "diff") && tab.preview;
          const pinned = Boolean(tab.pinned);
          const byAgent = tab.kind === "file" && Boolean(agentChanged[tab.path]);
          return (
            <div
              id={domId("editor-tab", tabId)}
              key={tabId}
              role="tab"
              aria-selected={active}
              data-tab-id={tabId}
              title={tab.kind === "terminal" ? tab.cwd : (path ?? tabTitle(tab))}
              onPointerDown={(event) => {
                const onButton = event.target instanceof Element && event.target.closest("button");
                if (event.button === 0 && !onButton) useEditor.getState().activate(tabId, group.id);
                startTabGesture(event, tabId, tabTitle(tab));
              }}
              onDragStart={(event) => event.preventDefault()}
              onMouseDown={(event: MouseEvent) => {
                if (event.button === 1) {
                  event.preventDefault();
                  if (!pinned) void closeTabsGuarded([tabId]);
                }
              }}
              onDoubleClick={() => useEditor.getState().keepOpen(tabId)}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ tabId, x: event.clientX, y: event.clientY });
              }}
              className={cn(
                "editor-tab group relative flex max-w-56 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-zinc-800/80 pr-1 pl-3 text-xs select-none",
                active ? "editor-tab-active bg-zinc-900 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200",
                stripDrop === index && "editor-tab-drop-before",
                stripDrop === index + 1 && index === group.tabs.length - 1 && "editor-tab-drop-after",
                drag?.tabId === tabId && "opacity-40",
              )}
            >
              <TabIcon tab={tab} />
              <span
                id={domId("editor-tab-title", tabId)}
                className={cn(
                  "truncate",
                  preview && "italic",
                  (mark === "deleted" || tab.kind === "diff") && "text-amber-200/90",
                  (mark === "deleted" || (tab.kind === "terminal" && tab.exited)) && "line-through",
                  tab.kind === "terminal" && tab.exited && "text-zinc-500",
                )}
              >
                {tabTitle(tab)}
              </span>
              {byAgent ? (
                <Sparkles id={domId("editor-tab-agent", tabId)} size={11} className="shrink-0 text-violet-300" aria-label="Changed by the agent" />
              ) : null}
              {pinned ? (
                <button
                  id={domId("editor-tab-unpin", tabId)}
                  type="button"
                  title="Unpin"
                  aria-label={`Unpin ${tabTitle(tab)}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    useEditor.getState().pinTab(tabId, false);
                  }}
                  className="relative ml-0.5 flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-700/70 hover:text-zinc-200"
                >
                  {dirty ? (
                    <span id={domId("editor-tab-dirty", tabId)} className="size-2 rounded-full bg-zinc-300 group-hover:hidden" />
                  ) : null}
                  <Pin id={domId("editor-tab-pin-icon", tabId)} size={11} className={cn(dirty && "hidden group-hover:block")} />
                </button>
              ) : (
                <button
                  id={domId("editor-tab-close", tabId)}
                  type="button"
                  aria-label={`Close ${tabTitle(tab)}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    void closeTabsGuarded([tabId]);
                  }}
                  className={cn(
                    "relative ml-0.5 flex size-5 shrink-0 items-center justify-center rounded hover:bg-zinc-700/70",
                    !active && !dirty && "opacity-0 group-hover:opacity-100",
                  )}
                >
                  {dirty ? (
                    <span id={domId("editor-tab-dirty", tabId)} className="size-2 rounded-full bg-zinc-300 group-hover:hidden" />
                  ) : null}
                  <X id={domId("editor-tab-close-icon", tabId)} size={12} className={cn(dirty && "hidden group-hover:block")} />
                </button>
              )}
            </div>
          );
        })}
        <div id={`editor-tabs-filler-${group.id}`} className="min-w-8 flex-1" onDoubleClick={() => requestNewFile()} />
        <div id={`editor-tabs-end-${group.id}`} className="shrink-0" style={{ width: TAB_PIN_WIDTH }} />
      </div>
      <div id={`editor-tab-new-pin-${group.id}`} className="pointer-events-none absolute top-0 right-0 bottom-0.5 z-10 flex" style={{ width: TAB_PIN_WIDTH }}>
        <div id={`editor-tab-new-fade-${group.id}`} className="w-4 shrink-0 bg-gradient-to-r from-transparent to-zinc-950" />
        <div id={`editor-tab-new-plate-${group.id}`} className="pointer-events-auto flex min-w-0 flex-1 items-center justify-end gap-0.5 bg-zinc-950 pr-1">
          <button
            id={`editor-tab-browser-${group.id}`}
            type="button"
            title="Open browser"
            aria-label="Open browser"
            onClick={() => useEditor.getState().openBrowser("")}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Globe id={`editor-tab-browser-icon-${group.id}`} size={14} strokeWidth={1.75} />
          </button>
          <button
            id={`editor-tab-terminal-${group.id}`}
            type="button"
            title="Open terminal"
            aria-label="Open terminal"
            aria-haspopup="menu"
            aria-expanded={shellMenu !== null}
            disabled={!project}
            onClick={openShellMenu}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
          >
            <SquareTerminal id={`editor-tab-terminal-icon-${group.id}`} size={14} strokeWidth={1.75} />
          </button>
          <button
            id={`editor-tab-new-${group.id}`}
            type="button"
            title="New chat"
            aria-label="New chat"
            disabled={!project}
            onClick={() => addChat(group)}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
          >
            <MessageSquarePlus id={`editor-tab-new-icon-${group.id}`} size={14} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {shellMenu ? (
        <TerminalShellMenu
          groupId={group.id}
          anchor={shellMenu}
          options={shellOptions}
          error={shellError}
          onClose={() => setShellMenu(null)}
          onChoose={(option) => {
            setShellMenu(null);
            if (!project) return;
            useEditor.getState().openTerminal(project, { group: group.id, shell: option.id, title: option.label });
          }}
        />
      ) : null}
      {menu && menuTab ? (
        <ContextMenu id="editor-tab-menu" label="Tab actions" x={menu.x} y={menu.y} onClose={closeMenu}>
          <ContextMenuItem id="editor-tab-menu-close" icon={<X />} label="Close" trailing={<Kbd text="Ctrl+W" />} onClick={run(() => void closeTabsGuarded([menu.tabId]))} />
          <ContextMenuItem
            id="editor-tab-menu-close-others"
            icon={<XCircle />}
            label="Close others"
            disabled={unpinned(group.tabs.filter((id) => id !== menu.tabId)).length === 0}
            onClick={run(() => void closeTabsGuarded(unpinned(group.tabs.filter((id) => id !== menu.tabId))))}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-left"
            icon={<XCircle />}
            label="Close to the left"
            disabled={unpinned(group.tabs.slice(0, Math.max(0, group.tabs.indexOf(menu.tabId)))).length === 0}
            onClick={run(() => void closeTabsGuarded(unpinned(group.tabs.slice(0, Math.max(0, group.tabs.indexOf(menu.tabId))))))}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-right"
            icon={<XCircle />}
            label="Close to the right"
            disabled={unpinned(group.tabs.slice(group.tabs.indexOf(menu.tabId) + 1)).length === 0}
            onClick={run(() => void closeTabsGuarded(unpinned(group.tabs.slice(group.tabs.indexOf(menu.tabId) + 1))))}
          />
          <ContextMenuItem
            id="editor-tab-menu-close-saved"
            icon={<XCircle />}
            label="Close saved"
            onClick={run(() => {
              const state = useEditor.getState();
              void closeTabsGuarded(
                unpinned(group.tabs).filter((id) => {
                  const tab = state.tabs[id];
                  const path = tab ? tabPath(tab, project) : null;
                  return !path || !state.docs[path]?.dirty;
                }),
              );
            })}
          />
          <ContextMenuItem id="editor-tab-menu-close-all" icon={<XCircle />} label="Close all" onClick={run(() => void closeTabsGuarded(unpinned(group.tabs)))} />
          <ContextMenuSeparator id="editor-tab-menu-separator-1" />
          {menuTab.pinned ? (
            <ContextMenuItem id="editor-tab-menu-unpin" icon={<PinOff />} label="Unpin" onClick={run(() => useEditor.getState().pinTab(menu.tabId, false))} />
          ) : (
            <ContextMenuItem id="editor-tab-menu-pin" icon={<Pin />} label="Pin" onClick={run(() => useEditor.getState().pinTab(menu.tabId, true))} />
          )}
          {(menuTab.kind === "file" || menuTab.kind === "diff") && menuTab.preview ? (
            <ContextMenuItem id="editor-tab-menu-keep" icon={<Pin />} label="Keep open" onClick={run(() => useEditor.getState().keepOpen(menu.tabId))} />
          ) : null}
          <ContextMenuItem
            id="editor-tab-menu-split"
            icon={<Columns2 />}
            label="Split right"
            disabled={groupCount >= MAX_GROUPS}
            onClick={run(() => {
              const state = useEditor.getState();
              state.activate(menu.tabId, group.id);
              state.splitRight();
            })}
          />
          {menuPath !== null ? (
            <>
              <ContextMenuSeparator id="editor-tab-menu-separator-2" />
              <ContextMenuItem
                id="editor-tab-menu-copy-path"
                icon={<Copy />}
                label="Copy path"
                onClick={run(() => void navigator.clipboard.writeText(filePath(project, menuPath)))}
              />
              <ContextMenuItem
                id="editor-tab-menu-copy-relative"
                icon={<Copy />}
                label="Copy relative path"
                onClick={run(() => void navigator.clipboard.writeText(menuPath))}
              />
              <ContextMenuItem id="editor-tab-menu-reveal" icon={<FolderSearch />} label="Reveal in Explorer" onClick={run(() => onReveal(menuPath))} />
              {menuTab.kind === "diff" ? (
                <ContextMenuItem id="editor-tab-menu-open-file" icon={<FileIcon id="editor-tab-menu-open-file-glyph" path={menuPath} />} label="Open file" onClick={run(() => useEditor.getState().openFile(menuPath))} />
              ) : null}
            </>
          ) : null}
        </ContextMenu>
      ) : null}
    </div>
  );
});

const WINDOWS = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

function fallbackShells(): ShellOption[] {
  if (WINDOWS) {
    return [
      { id: "powershell.exe", label: "PowerShell", detail: "5.1", group: "Windows", program: "powershell.exe", defaultShell: true },
      { id: "cmd.exe", label: "Command Prompt", detail: "cmd", group: "Windows", program: "cmd.exe", defaultShell: false },
    ];
  }
  return [
    { id: "zsh", label: "zsh", detail: "zsh", group: "Unix", program: "zsh", defaultShell: false },
    { id: "bash", label: "Bash", detail: "bash", group: "Unix", program: "bash", defaultShell: true },
    { id: "sh", label: "sh", detail: "sh", group: "Unix", program: "sh", defaultShell: false },
  ];
}

function shellGroupLabel(name: string) {
  if (name === "Unix") return WINDOWS ? "Linux and Bash" : "Unix";
  return name;
}

function shellGroups(options: ShellOption[]) {
  const order = ["Windows", "Unix", "Other"];
  const groups: { name: string; options: ShellOption[] }[] = [];
  for (const option of options) {
    const name = option.group || "Other";
    const existing = groups.find((group) => group.name === name);
    if (existing) existing.options.push(option);
    else groups.push({ name, options: [option] });
  }
  const rank = (name: string) => {
    const index = order.indexOf(name);
    return index < 0 ? order.length : index;
  };
  groups.sort((left, right) => rank(left.name) - rank(right.name));
  return groups;
}

function TerminalShellMenu({
  groupId,
  anchor,
  options,
  error,
  onClose,
  onChoose,
}: {
  groupId: string;
  anchor: { x: number; y: number; right: number };
  options: ShellOption[] | null;
  error: string;
  onClose: () => void;
  onChoose: (option: ShellOption) => void;
}) {
  const ready = options === null ? null : options.length > 0 ? options : fallbackShells();
  const groups = ready ? shellGroups(ready) : [];
  return (
    <ContextMenu
      key={ready === null ? "loading" : String(ready.length)}
      id={`editor-terminal-menu-${groupId}`}
      label="Open terminal"
      x={anchor.x}
      y={anchor.y}
      anchorRight={anchor.right}
      className="max-h-80 min-w-60 overflow-y-auto"
      onClose={onClose}
    >
      <div id={`editor-terminal-menu-title-${groupId}`} className="px-2 pt-1 pb-0.5 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
        Open terminal
      </div>
      {error ? (
        <p id={`editor-terminal-menu-error-${groupId}`} title={error} className="px-2 py-1 text-[10px] text-zinc-500">
          Showing the shells that are always available.
        </p>
      ) : null}
      {ready === null ? (
        <p id={`editor-terminal-menu-loading-${groupId}`} className="px-2 py-1.5 text-xs text-zinc-500">
          Looking for shells…
        </p>
      ) : (
        groups.map((group, index) => (
          <div id={domId(`editor-terminal-group-${groupId}`, group.name)} key={group.name}>
            {index > 0 ? <ContextMenuSeparator id={domId(`editor-terminal-separator-${groupId}`, group.name)} /> : null}
            <div id={domId(`editor-terminal-group-label-${groupId}`, group.name)} className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
              {shellGroupLabel(group.name)}
            </div>
            {group.options.map((option) => {
              const itemId = domId(`editor-terminal-shell-${groupId}`, option.id);
              return (
                <ContextMenuItem
                  key={option.id}
                  id={itemId}
                  icon={<SquareTerminal />}
                  label={option.label}
                  title={option.program}
                  trailing={
                    <span id={`${itemId}-hint`} className="pl-3 text-[0.85em] text-zinc-500">
                      {option.defaultShell ? "Default" : option.detail}
                    </span>
                  }
                  onClick={() => onChoose(option)}
                />
              );
            })}
          </div>
        ))
      )}
    </ContextMenu>
  );
}

function Kbd({ text }: { text: string }) {
  return (
    <span id={`kbd-${text.replace(/\W+/g, "-").toLowerCase()}`} className="text-[0.85em] text-zinc-500">
      {text}
    </span>
  );
}
