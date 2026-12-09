import { Columns2, Copy, FolderSearch, GitCompare, GitGraph, GitPullRequest, Layers, Pin, PinOff, Sparkles, X, XCircle } from "lucide-react";
import { useState, type DragEvent, type MouseEvent } from "react";
import { closeTabsGuarded, diffDocumentPath, requestNewFile } from "../../lib/editor-actions";
import { cn } from "../../lib/cn";
import { joinPath } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { tabTitle, useEditor, type Group, type Tab } from "../../lib/stores/editor";
import { domId } from "../../lib/tree";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { FileIcon } from "./FileIcon";

const DRAG_TYPE = "application/x-ce-ade-tab";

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
  }
}

function tabPath(tab: Tab, project: string) {
  if (tab.kind === "file") return tab.path;
  if (tab.kind === "diff") return diffDocumentPath(tab, project);
  return null;
}

export function EditorTabs({ group, focused, project, onReveal }: Props) {
  const tabs = useEditor((state) => state.tabs);
  const docs = useEditor((state) => state.docs);
  const groupCount = useEditor((state) => state.groups.length);
  const agentChanged = useAgents((state) => state.changed);
  const unpinned = (ids: string[]) => ids.filter((id) => !tabs[id]?.pinned);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  const onDragStart = (event: DragEvent, tabId: string) => {
    event.dataTransfer.setData(DRAG_TYPE, tabId);
    event.dataTransfer.effectAllowed = "move";
  };

  const onDragOver = (event: DragEvent, index: number) => {
    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setDropIndex(event.clientX > rect.left + rect.width / 2 ? index + 1 : index);
  };

  const onDrop = (event: DragEvent) => {
    const tabId = event.dataTransfer.getData(DRAG_TYPE);
    const index = dropIndex ?? group.tabs.length;
    setDropIndex(null);
    if (!tabId) return;
    event.preventDefault();
    const from = group.tabs.indexOf(tabId);
    useEditor.getState().moveTab(tabId, group.id, from >= 0 && from < index ? index - 1 : index);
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
      role="tablist"
      className={cn("editor-tabs flex h-9 shrink-0 items-stretch border-b border-zinc-800 bg-zinc-950", focused && "editor-tabs-focused")}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(DRAG_TYPE)) event.preventDefault();
      }}
      onDragLeave={() => setDropIndex(null)}
      onDrop={onDrop}
    >
      <div id={`editor-tabs-scroll-${group.id}`} className="flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        {group.tabs.map((tabId, index) => {
          const tab = tabs[tabId];
          if (!tab) return null;
          const active = group.active === tabId;
          const path = tabPath(tab, project);
          const doc = path ? docs[path] : undefined;
          const dirty = Boolean(doc?.dirty);
          const preview = (tab.kind === "file" || tab.kind === "diff") && tab.preview;
          const pinned = Boolean(tab.pinned);
          const byAgent = tab.kind === "file" && Boolean(agentChanged[tab.path]);
          return (
            <div
              id={domId("editor-tab", tabId)}
              key={tabId}
              role="tab"
              aria-selected={active}
              draggable
              title={path ?? tabTitle(tab)}
              onDragStart={(event) => onDragStart(event, tabId)}
              onDragOver={(event) => onDragOver(event, index)}
              onMouseDown={(event: MouseEvent) => {
                if (event.button === 1) {
                  event.preventDefault();
                  if (!pinned) void closeTabsGuarded([tabId]);
                }
              }}
              onClick={() => useEditor.getState().activate(tabId, group.id)}
              onDoubleClick={() => useEditor.getState().keepOpen(tabId)}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ tabId, x: event.clientX, y: event.clientY });
              }}
              className={cn(
                "editor-tab group relative flex max-w-56 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-zinc-800/80 pr-1 pl-3 text-xs select-none",
                active ? "editor-tab-active bg-zinc-900 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200",
                dropIndex === index && "editor-tab-drop-before",
                dropIndex === index + 1 && index === group.tabs.length - 1 && "editor-tab-drop-after",
              )}
            >
              <TabIcon tab={tab} />
              <span
                id={domId("editor-tab-title", tabId)}
                className={cn("truncate", preview && "italic", (doc?.deleted || tab.kind === "diff") && "text-amber-200/90", doc?.deleted && "line-through")}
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
      </div>
      <div id={`editor-tabs-actions-${group.id}`} className="flex shrink-0 items-center gap-0.5 px-1.5">
        {groupCount < 2 ? (
          <button
            id={`editor-split-${group.id}`}
            type="button"
            title="Split editor right (Ctrl+\)"
            aria-label="Split editor right"
            onClick={() => {
              useEditor.getState().focusGroup(group.id);
              useEditor.getState().splitRight();
            }}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Columns2 id={`editor-split-icon-${group.id}`} size={14} strokeWidth={1.75} />
          </button>
        ) : null}
        {group.tabs.length > 0 ? (
          <button
            id={`editor-close-group-${group.id}`}
            type="button"
            title="Close all tabs in this group"
            aria-label="Close all tabs in this group"
            onClick={() => void closeTabsGuarded(unpinned(group.tabs))}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <XCircle id={`editor-close-group-icon-${group.id}`} size={14} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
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
            label={groupCount < 2 ? "Split right" : "Move to other group"}
            onClick={run(() => {
              const state = useEditor.getState();
              if (state.groups.length < 2) {
                state.activate(menu.tabId, group.id);
                state.splitRight();
              } else {
                const other = state.groups.find((item) => item.id !== group.id);
                if (other) state.moveTab(menu.tabId, other.id);
              }
            })}
          />
          {menuPath !== null ? (
            <>
              <ContextMenuSeparator id="editor-tab-menu-separator-2" />
              <ContextMenuItem
                id="editor-tab-menu-copy-path"
                icon={<Copy />}
                label="Copy path"
                onClick={run(() => void navigator.clipboard.writeText(joinPath(project, menuPath)))}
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
}

function Kbd({ text }: { text: string }) {
  return (
    <span id={`kbd-${text.replace(/\W+/g, "-").toLowerCase()}`} className="text-[10px] text-zinc-500">
      {text}
    </span>
  );
}
