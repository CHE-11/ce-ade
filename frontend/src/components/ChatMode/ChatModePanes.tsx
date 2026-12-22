import { useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react";
import { MAX_GROUPS, type SplitDirection } from "@/lib/stores/editor";
import { indexInStrip, previewChatTab, zoneAt } from "@/lib/tab-drag";
import { moveTabs, panes, positions, reorderPane, resize, syncLayout, type Box, type Layout, type Pane } from "@/lib/chat-panes";
import { EditorDropOverlay, TabDragGhost } from "../Editor/EditorArea";
import { ChatModeTabs } from "./ChatModeTabs";

type Props = ComponentProps<typeof ChatModeTabs> & {
  blank: () => string;
  onShown: (keys: string[]) => void;
  attach: (keys: string[], target: string) => void;
  content: (key: string, shown: boolean, primary: boolean) => ReactNode;
};

function bounds(box: Box) {
  return { left: box.x + "%", top: box.y + "%", width: box.width + "%", height: box.height + "%" };
}

export function ChatModePanes({ blank, attach, content, onShown, ...tabs }: Props) {
  const { state, tools, files } = tabs;
  const active = tools.active ?? state.active;
  const ids = [...state.tabs.map(t => t.key), ...files.map(t => t.id), ...tools.tabs.map(t => t.id)];
  const [layout, set] = useState<{ tree: Layout; previous: string }>(() => ({
    tree: { kind: "pane", id: "chat", tabs: ids, active }, previous: active,
  }));
  const tree = syncLayout(layout.tree, ids, active, layout.previous);
  const { groups, dividers } = positions(tree);
  const list = [...groups.keys()];
  const canSplit = list.length < MAX_GROUPS;
  const shown = JSON.stringify(list.map(p => p.active));
  useLayoutEffect(() => { onShown(JSON.parse(shown)); }, [shown, onShown]);

  function select(key: string) {
    if (key === active) return;
    if (state.tabs.some(t => t.key === key)) tabs.activate(key);
    else tools.select(key);
  }

  useLayoutEffect(() => {
    if (tree !== layout.tree || active !== layout.previous) set({ tree, previous: active });
  }, [tree, active, layout]);

  function commit(next: Layout) {
    set({ tree: next, previous: active });
    tabs.reorder(panes(next).flatMap(p => p.tabs));
  }

  function move(keys: string[], target: Pane, direction?: SplitDirection, index?: number) {
    if (!keys.every(key => ids.includes(key))) return;
    let base = tree;
    if (direction && target.tabs.every(key => keys.includes(key))) {
      // A single-tab split leaves a fresh conversation in the original pane.
      base = reorderPane(tree, target, [...target.tabs, blank()]);
    }
    commit(moveTabs(base, keys, target.id, direction, index));
    select(keys[0]);
  }

  function drag(keys: string[], title: string, x: number, y: number, drop: boolean) {
    const el = document.elementFromPoint(x, y);
    const body = el?.closest<HTMLElement>("[data-chat-body]");
    const strip = el?.closest<HTMLElement>("[data-chat-strip]");
    const target = list.find(p => p.id === (strip?.dataset.chatStrip ?? body?.dataset.chatBody));
    const composer = body && el?.closest<HTMLElement>("[data-ai-chat-composer]");
    const attachable = composer && target && keys.some(key => key !== target.active);
    const zone = body && target && !composer
      ? zoneAt(x, y, body.getBoundingClientRect(), canSplit, target.tabs.includes(keys[0])) : null;
    const index = strip ? indexInStrip(strip, x) : null;
    if (!drop) {
      previewChatTab({ x, y, tabId: keys[0], title: attachable ? "Release to attach · " + title : title,
        groupId: zone ? target!.id : null, zone, tabGroupId: strip?.dataset.chatStrip ?? null,
        dropIndex: index, composerId: attachable ? composer.id : null });
      return;
    }
    if (!target) return;
    if (composer) {
      if (attachable) {
        select(target.active);
        attach(keys.filter(key => key !== target.active), target.active);
      }
    } else if (zone && zone !== "center") move(keys, target, zone);
    else if (!target.tabs.includes(keys[0])) move(keys, target, undefined, index ?? undefined);
  }

  return <div id="chat-content" className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
    {list.map(p => {
      const owns = (id: string) => p.tabs.includes(id);
      return <div id={p.id + "-navigation"} key={p.id} className="absolute overflow-hidden"
        style={bounds(groups.get(p)!)} onPointerDownCapture={event => {
          if ((event.target as Element).closest("[data-chat-actions]")) select(p.active);
        }}>
        <ChatModeTabs {...tabs} prefix={p.id}
          state={{ ...state, active: p.active, tabs: state.tabs.filter(t => owns(t.key)) }}
          tools={{ ...tools, active: state.tabs.some(t => t.key === p.active) ? null : p.active,
            tabs: tools.tabs.filter(t => owns(t.id)), tail: p.tabs }}
          files={files.filter(t => owns(t.id))}
          pane={{ id: p.id, canSplit, split: (keys, dir) => move(keys, p, dir), drag, cancel: () => previewChatTab(null) }}
          reorder={order => commit(reorderPane(tree, p, order))} />
      </div>;
    })}
    {ids.map(key => {
      const p = list.find(group => group.active === key);
      const child = content(key, !!p, p === list[0]);
      if (!child) return null;
      const box = p && groups.get(p);
      return <div id={"chat-view-" + key} key={key} data-chat-body={p?.id}
        onPointerDownCapture={() => select(key)} onFocusCapture={() => select(key)}
        className={box ? "absolute flex min-h-0 min-w-0 overflow-hidden" : "hidden"}
        style={box && { ...bounds(box), top: `calc(${box.y}% + 2.5rem)`, height: `calc(${box.height}% - 2.5rem)` }}>
        {child}
        {p && <EditorDropOverlay groupId={p.id} />}
      </div>;
    })}
    {[...dividers].map(([node, box]) => {
      const { row, ratio, id } = node;
      const change = (value: number) => set({ tree: resize(tree, id, value), previous: active });
      return <div id={"chat-split-" + id} key={id} role="separator" aria-label="Resize chat panes" tabIndex={0}
        aria-orientation={row ? "vertical" : "horizontal"} aria-valuemin={15} aria-valuemax={85} aria-valuenow={Math.round(ratio * 100)}
        className={row ? "splitter splitter-vertical" : "splitter splitter-horizontal"}
        style={{ position: "absolute", left: box.x + (row ? box.width * ratio : 0) + "%",
          top: box.y + (row ? 0 : box.height * ratio) + "%", ...(row ? { height: box.height + "%" } : { width: box.width + "%" }) }}
        onDoubleClick={() => change(.5)}
        onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const rect = e.currentTarget.parentElement!.getBoundingClientRect();
          change(row ? (100 * (e.clientX - rect.left) / rect.width - box.x) / box.width
            : (100 * (e.clientY - rect.top) / rect.height - box.y) / box.height);
        }}
        onKeyDown={e => {
          const keys = row ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
          if (!keys.includes(e.key)) return;
          e.preventDefault();
          change(ratio + (e.key === keys[0] ? -.05 : .05));
        }} />;
    })}
    <TabDragGhost />
  </div>;
}
