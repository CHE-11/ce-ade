import { ArrowUp, Check, GripVertical, Paperclip, Pencil, Sparkles, X } from "lucide-react";
import { memo, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { hasPromptAttachment, isLargePaste } from "../../lib/agent-context";
import { clipboardMediaFiles, filePath, pickAttachmentPaths } from "../../lib/agent-media";
import { contextMentionToken, displayMentions } from "../../lib/agent-mentions";
import { cn } from "../../lib/cn";
import { pastedDraft } from "../../lib/composer-transfer";
import { clipboardFilePaths } from "../../lib/git-client";
import { useAgents, type QueuedAttachment, type SessionState } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";
import { domId, messageOf } from "../../lib/tree";

import { THINKING_LEVELS, offeredThinking } from "../../lib/agent-models";
import { catalogWorkModes, workModeOf } from "../../lib/agent-work-modes";
import { supportsFast } from "../../lib/fast-mode";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { FastToggle } from "../FastToggle";
import { ModelCombobox } from "../Settings/ModelCombobox";
import { ThinkingLevelIcon, thinkingLevelColor } from "../ThinkingLevelIcon";
import { AgentBrandIcon, hasAgentBrand } from "./AgentBrandIcon";
import { AgentComposerAttachments } from "./AgentComposerAttachments";
import { useChatProviders } from "./useChatProviders";
import { useAgentComposerModels } from "./useAgentComposerModels";
import { WorkModeIcon, workModeColor } from "./WorkModeIcon";

type QueueTarget = { agent: string; session: string };
type QueueProps = {
  id: string;
  queue: SessionState["queue"];
  target: QueueTarget;
  project: string | null;
  multiProject: boolean;
  dropTarget: string | null;
};

function pastedFiles(data: DataTransfer, project: string) {
  const copied = pastedDraft(data, project);
  if (copied && !copied.text.trim() && copied.context.every(file => !file.chat && !file.page && !file.folder && file.text == null)) {
    return Promise.resolve([...copied.context, ...copied.media].map(file => file.path));
  }
  const files = clipboardMediaFiles(data).map(file => filePath(file) ?? file);
  if (!files.length && data.types.length && !data.types.includes("Files")) {
    const pastedText = data.getData("text/plain");
    return isLargePaste(pastedText) ? Promise.resolve([{ pastedText }]) : null;
  }
  if (files.length && files.every(file => typeof file === "string")) return Promise.resolve(files);
  // WebView2 exposes file contents without disk paths. Prefer the native list
  // for copied files, keeping clipboard-only images such as screenshots intact.
  return clipboardFilePaths().catch(() => []).then(paths => paths.length ? paths : files);
}

function indexInQueue(list: HTMLElement, y: number) {
  const rows = list.querySelectorAll<HTMLElement>("[data-queue-turn]");
  let index = 0;
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return index;
    index += 1;
  }
  return index;
}

type QueueGesture = {
  pointerId: number;
  turnId: string;
  originX: number;
  originY: number;
  x: number;
  y: number;
  moved: boolean;
  dropIndex: number | null;
  frame: number;
};

type QueueMenu = { kind: "provider" | "thinking" | "mode"; turnId: string; trigger: HTMLButtonElement; x: number; y: number; right: number };

const chipClass = "inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:pointer-events-none disabled:opacity-50";

type QueueItem = QueueProps["queue"][number];
type Configure = (changes: Parameters<ReturnType<typeof useAgents.getState>["configureQueued"]>[1]) => void;

function QueueModel({ row, agent, item, configure }: {
  row: string; agent: string; item: QueueItem; configure: Configure;
}) {
  const { catalog, modelsLoading, resolve } = useAgentComposerModels(agent);
  const model = resolve(item.model);
  return <ModelCombobox id={row + "-model"} compact value={model} models={catalog} loading={modelsLoading}
    disabled={false} allowCustom={false} title={model || "Provider default"}
    onChange={model => configure({ model })} />;
}

export const AgentQueue = memo(function AgentQueue({ id, queue, target, project, multiProject, dropTarget }: QueueProps) {
  const { agent } = target;
  const advertised = useAgentCatalog(state => state.advertised);
  const { agents, labelOf } = useChatProviders();
  const sendKey = useSettings((state) => state.chat.sendKey);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [attachingId, setAttachingId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [menu, setMenu] = useState<QueueMenu | null>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const editingRef = useRef<string | null>(null);
  const skipCommit = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const dragRef = useRef<QueueGesture | null>(null);
  const dropIndexRef = useRef<number | null>(null);
  const queueRef = useRef(queue);
  const targetRef = useRef(target);
  const stopGesture = useRef<(() => void) | null>(null);
  queueRef.current = queue;
  targetRef.current = target;

  useEffect(() => {
    if (editingId && !queue.some((item) => item.turnId === editingId)) {
      editingRef.current = null;
      setEditingId(null);
    }
  }, [editingId, queue]);

  useEffect(() => {
    const area = editRef.current;
    if (!area) return;
    area.focus();
    const end = area.value.length;
    area.setSelectionRange(end, end);
  }, [editingId]);

  useEffect(() => {
    const area = editRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(160, area.scrollHeight)}px`;
  }, [draft, editingId]);

  useEffect(() => () => stopGesture.current?.(), []);

  const startEdit = (turnId: string, text: string) => {
    skipCommit.current = false;
    editingRef.current = turnId;
    setDraft(text);
    setEditingId(turnId);
  };

  const commitEdit = (turnId: string) => {
    if (skipCommit.current) {
      skipCommit.current = false;
      return;
    }
    const trimmed = draft.trim();
    const queued = queue.find((item) => item.turnId === turnId);
    const original = queued?.text ?? "";
    if (editingRef.current === turnId) {
      editingRef.current = null;
      setEditingId(null);
    }
    if (trimmed === original) return;
    if (!trimmed && (!queued || !hasPromptAttachment(queued.context, queued.media) || queued.worktree)) return;
    useAgents.getState().updateQueued(turnId, trimmed, target);
  };

  const closeEdit = () => {
    skipCommit.current = true;
    editingRef.current = null;
    setEditingId(null);
  };

  const sendNow = (turnId: string) => {
    if (editingRef.current === turnId) {
      const trimmed = draft.trim();
      const queued = queue.find((item) => item.turnId === turnId);
      if (!trimmed && (!queued || !hasPromptAttachment(queued.context, queued.media) || queued.worktree)) return;
      if (trimmed !== queued?.text) useAgents.getState().updateQueued(turnId, trimmed, target);
      closeEdit();
    }
    useAgents.getState().sendQueuedNow(turnId, target);
  };

  const remove = (turnId: string) => {
    if (editingRef.current === turnId) closeEdit();
    useAgents.getState().removeQueued(turnId, target);
  };

  const attach = async (turnId: string, source: Promise<QueuedAttachment[]>) => {
    if (!project) return;
    setAttachingId(turnId);
    try {
      const files = await source;
      if (files.length) await useAgents.getState().attachQueued(turnId, files, target, project, multiProject);
    } catch (error) {
      if (useAgents.getState().project === project) useAgents.getState().showNotice(messageOf(error));
    } finally {
      setAttachingId(current => current === turnId ? null : current);
    }
  };

  const openMenu = (kind: QueueMenu["kind"], turnId: string, trigger: HTMLButtonElement) => {
    const rect = trigger.getBoundingClientRect();
    setMenu({ kind, turnId, trigger, x: rect.left, y: rect.top, right: rect.right });
  };
  const closeMenu = () => {
    menu?.trigger.focus({ preventScroll: true });
    setMenu(null);
  };
  const menuItem = menu ? queue.find((item) => item.turnId === menu.turnId) : undefined;
  const menuAgent = menuItem?.queueAgent ?? agent;
  const { resolve } = useAgentComposerModels(menuAgent);
  const offered = menuItem && offeredThinking(advertised, menuAgent, resolve(menuItem.model));
  const pick = (changes: Parameters<ReturnType<typeof useAgents.getState>["configureQueued"]>[1]) => {
    if (menu) useAgents.getState().configureQueued(menu.turnId, changes, target);
    closeMenu();
  };
  const menuProps = menu && {
    x: menu.x,
    y: menu.y,
    anchorRight: menu.right,
    above: true,
    scrollParentId: id,
    onClose: () => setMenu(null),
    onEscape: () => {
      closeMenu();
      return true;
    },
  };

  // Pointer tracking. WebView2 does not deliver an HTML5 drop for an in-app reorder.
  const beginQueueDrag = (event: ReactPointerEvent<HTMLButtonElement>, turnId: string) => {
    if (event.button !== 0 || dragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    dragRef.current = {
      pointerId: event.pointerId,
      turnId,
      originX: event.clientX,
      originY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      dropIndex: null,
      frame: 0,
    };

    const place = (x: number, y: number) => {
      const list = listRef.current;
      const current = dragRef.current;
      if (!list || !current) return;
      const rect = list.getBoundingClientRect();
      const over = x >= rect.left - 12 && x <= rect.right + 12 && y >= rect.top - 12 && y <= rect.bottom + 12;
      const index = over ? indexInQueue(list, y) : null;
      current.dropIndex = index;
      if (dropIndexRef.current !== index) {
        dropIndexRef.current = index;
        setDropIndex(index);
      }
    };

    const tick = () => {
      const current = dragRef.current;
      const list = listRef.current;
      if (!current || !list) return;
      const rect = list.getBoundingClientRect();
      const over = current.x >= rect.left - 12 && current.x <= rect.right + 12 && current.y >= rect.top - 12 && current.y <= rect.bottom + 12;
      if (over && current.y < rect.top + 18) list.scrollTop -= 8;
      else if (over && current.y > rect.bottom - 18) list.scrollTop += 8;
      place(current.x, current.y);
      current.frame = requestAnimationFrame(tick);
    };

    const finish = (commit: boolean) => {
      const current = dragRef.current;
      if (!current) return;
      dragRef.current = null;
      cancelAnimationFrame(current.frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("queue-dragging");
      stopGesture.current = null;
      dropIndexRef.current = null;
      setDragId(null);
      setDropIndex(null);
      if (!commit || !current.moved || current.dropIndex == null) return;
      const from = queueRef.current.findIndex((item) => item.turnId === current.turnId);
      if (from < 0) return;
      const to = from < current.dropIndex ? current.dropIndex - 1 : current.dropIndex;
      if (to !== from) useAgents.getState().reorderQueued(current.turnId, to, targetRef.current);
    };

    const onMove = (ev: PointerEvent) => {
      const current = dragRef.current;
      if (!current || ev.pointerId !== current.pointerId) return;
      current.x = ev.clientX;
      current.y = ev.clientY;
      if (!current.moved) {
        if (Math.hypot(ev.clientX - current.originX, ev.clientY - current.originY) < 4) return;
        current.moved = true;
        document.body.classList.add("queue-dragging");
        setDragId(current.turnId);
        try {
          handle.setPointerCapture(current.pointerId);
        } catch {
          // The row can unmount if the queue changes mid-drag.
        }
        current.frame = requestAnimationFrame(tick);
      }
      ev.preventDefault();
      place(ev.clientX, ev.clientY);
    };

    const onUp = (ev: PointerEvent) => {
      if (!dragRef.current || ev.pointerId !== dragRef.current.pointerId) return;
      finish(ev.type !== "pointercancel");
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !dragRef.current) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };

    stopGesture.current = () => finish(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey, true);
  };

  return (
    <>
    <ul id={id} ref={listRef} aria-label="Queued messages" className="mb-1.5 flex max-h-40 flex-col gap-1 overflow-y-auto">
      {queue.map((item, index) => {
        const editing = editingId === item.turnId;
        const invalidDraft = editing && !draft.trim() && (!hasPromptAttachment(item.context, item.media) || !!item.worktree);
        const row = domId(id + "-item", item.turnId);
        // A mentioned image has both a path reference and a previewable media entry.
        const mediaTokens = new Set(item.media.map(file => file.mentionToken).filter(Boolean));
        const context = item.context.filter(file => !mediaTokens.has(contextMentionToken(file) ?? ""));
        const configure = (changes: Parameters<ReturnType<typeof useAgents.getState>["configureQueued"]>[1]) =>
          useAgents.getState().configureQueued(item.turnId, changes, target);
        const modeLocked = Boolean(item.modeCommand || item.buildPlan || item.swarm?.resumeFrom || item.isAutoFix || item.handoff);
        const thinking = THINKING_LEVELS.find((level) => level.id === item.thinking);
        const work = workModeOf(item.workMode);
        const provider = item.queueAgent ?? agent;
        const providerTitle = "Queued provider: " + labelOf(provider) + (item.provider ? "" : " (follow chat)");
        return (
          <li
            id={row}
            key={item.turnId}
            data-queue-turn={item.turnId}
            data-agent-composer=""
            className={cn(
              "flex shrink-0 flex-wrap items-center gap-0.5 rounded bg-zinc-900 px-1 py-0.5 text-[11px] text-zinc-400 select-none",
              dropTarget === row && "bg-sky-500/10 ring-1 ring-sky-500 ring-inset",
              editing && "items-start",
              dragId === item.turnId && "opacity-40",
              dropIndex === index && "shadow-[inset_0_2px_0_0_#38bdf8]",
              dropIndex === index + 1 && index === queue.length - 1 && "shadow-[inset_0_-2px_0_0_#38bdf8]",
            )}
          >
            <button
              id={domId("agent-queue-drag", item.turnId)}
              type="button"
              title="Drag to reorder"
              aria-label="Drag to reorder"
              onPointerDown={(event) => {
                if (!editing) beginQueueDrag(event, item.turnId);
              }}
              className={cn(
                "flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300",
                editing && "mt-0.5",
              )}
            >
              <GripVertical id={domId("agent-queue-drag-icon", item.turnId)} size={11} />
            </button>
            {editing ? (
              <textarea
                id={domId("agent-queue-input", item.turnId)}
                ref={editRef}
                value={draft}
                rows={1}
                spellCheck
                aria-label="Edit queued message"
                onChange={(event) => setDraft(event.target.value)}
                onPaste={event => {
                  if (!project) return;
                  const files = pastedFiles(event.clipboardData, project);
                  if (!files) return;
                  event.preventDefault();
                  event.stopPropagation();
                  void attach(item.turnId, files);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    closeEdit();
                    return;
                  }
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    const shouldSave =
                      sendKey === "ctrl-enter"
                        ? (event.ctrlKey || event.metaKey) && !event.altKey
                        : !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
                    if (shouldSave) {
                      event.preventDefault();
                      commitEdit(item.turnId);
                    }
                  }
                }}
                onBlur={() => commitEdit(item.turnId)}
                className="max-h-40 min-h-5 min-w-0 flex-1 resize-none bg-transparent px-1 py-0.5 text-[11px] text-zinc-100 outline-none select-text"
              />
            ) : (
              <button
                id={domId("agent-queue-text", item.turnId)}
                type="button"
                title={[item.text, ...item.media.map((file) => file.name)].filter(Boolean).join("\n")}
                onClick={() => startEdit(item.turnId, item.text)}
                className="flex min-w-0 flex-1 items-center gap-1 px-0.5 py-0.5 text-left hover:text-zinc-100"
              >
                <span id={domId("agent-queue-label", item.turnId)} className="shrink-0 text-zinc-500">
                  Queued:
                </span>
                <span id={domId("agent-queue-message", item.turnId)} className="truncate">
                  {item.text ? displayMentions(item.text) : "Add a message"}
                </span>
              </button>
            )}
            <div id={domId("agent-queue-actions", item.turnId)} className="flex shrink-0 items-center">
              <button
                id={row + "-attach"}
                type="button"
                title="Attach files"
                aria-label="Attach files to queued message"
                aria-busy={attachingId === item.turnId}
                disabled={!project || attachingId !== null}
                onMouseDown={event => event.preventDefault()}
                onClick={() => void attach(item.turnId, pickAttachmentPaths())}
                className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
              >
                <Paperclip id={row + "-attach-icon"} size={12} />
              </button>
              <button
                id={domId("agent-queue-send", item.turnId)}
                type="button"
                title="Send now"
                aria-label="Send now"
                disabled={invalidDraft || attachingId === item.turnId}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => sendNow(item.turnId)}
                className={cn(
                  "flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-sky-300 disabled:pointer-events-none disabled:opacity-30",
                  editing && "mt-0.5",
                )}
              >
                <ArrowUp id={domId("agent-queue-send-icon", item.turnId)} size={11} />
              </button>
              {editing ? (
                <button
                  id={domId("agent-queue-save", item.turnId)}
                  type="button"
                  title="Save"
                  aria-label="Save queued message"
                  disabled={invalidDraft}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => commitEdit(item.turnId)}
                  className={cn(
                    "flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-30",
                    editing && "mt-0.5",
                  )}
                >
                  <Check id={domId("agent-queue-save-icon", item.turnId)} size={11} />
                </button>
              ) : (
                <button
                  id={domId("agent-queue-edit", item.turnId)}
                  type="button"
                  title="Edit"
                  aria-label="Edit queued message"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => startEdit(item.turnId, item.text)}
                  className="flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <Pencil id={domId("agent-queue-edit-icon", item.turnId)} size={11} />
                </button>
              )}
              <button
                id={domId("agent-queue-remove", item.turnId)}
                type="button"
                title="Remove from queue"
                aria-label="Remove from queue"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => remove(item.turnId)}
                className={cn("flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100", editing && "mt-0.5")}
              >
                <X id={domId("agent-queue-remove-icon", item.turnId)} size={11} />
              </button>
            </div>
            <AgentComposerAttachments
              compact
              sid={suffix => row + "-" + suffix}
              project={project}
              context={context}
              media={item.media.map(file => ({ ...file, id: file.path, previewUrl: null }))}
              onRemoveContext={removeContext => useAgents.getState().updateQueued(item.turnId, { removeContext }, target)}
              onRemoveMedia={removeMedia => useAgents.getState().updateQueued(item.turnId, { removeMedia }, target)}
            />
            <div id={row + "-options"} className="flex min-w-0 basis-full flex-wrap items-center gap-0.5 pl-5">
              <button id={row + "-provider"} type="button" aria-haspopup="menu"
                aria-expanded={menu?.kind === "provider" && menu.turnId === item.turnId}
                aria-label={providerTitle} title={providerTitle}
                onClick={event => openMenu("provider", item.turnId, event.currentTarget)}
                className={cn(chipClass, item.provider ? "bg-zinc-800 text-zinc-100" : "text-zinc-300")}>
                {hasAgentBrand(provider) ? (
                  <AgentBrandIcon id={row + "-provider-brand"} agent={provider} />
                ) : (
                  <Sparkles id={row + "-provider-brand"} size={14} className="shrink-0 text-violet-300" />
                )}
                {(item.provider || !hasAgentBrand(provider)) &&
                  <span id={row + "-provider-label"} className="max-w-24 truncate">{labelOf(provider)}</span>}
              </button>
              {item.workMode === "cheap" && <span id={row + "-cap"} className="text-[10px] text-zinc-400" title="Maximum model and thinking level">Max</span>}
              <QueueModel row={row} agent={provider} item={item} configure={configure} />
              <button id={row + "-thinking"} type="button" aria-haspopup="menu"
                aria-expanded={menu?.kind === "thinking" && menu.turnId === item.turnId}
                aria-label={`Queued thinking level: ${thinking?.label ?? "Default"}`}
                title={thinking ? `${thinking.label} thinking` : `Default thinking is left to ${labelOf(provider)}`}
                onClick={event => openMenu("thinking", item.turnId, event.currentTarget)}
                className={cn(chipClass, thinkingLevelColor(thinking?.id))}>
                <ThinkingLevelIcon id={row + "-thinking-icon"} level={thinking?.id} size={14} />
                <span id={row + "-thinking-label"}>{thinking?.label ?? "Default"}</span>
              </button>
              <button id={row + "-mode"} type="button" aria-haspopup="menu" disabled={modeLocked}
                aria-expanded={menu?.kind === "mode" && menu.turnId === item.turnId}
                aria-label={`Queued work mode: ${work.label}`}
                title={item.modeCommand ? "Edit the slash command to change mode" : `${work.label} mode. ${work.hint}`}
                onClick={event => openMenu("mode", item.turnId, event.currentTarget)}
                className={cn(chipClass, workModeColor(work.id))}>
                <WorkModeIcon id={row + "-mode-icon"} mode={work.id} className="size-3.5" />
                <span id={row + "-mode-label"}>{work.label}</span>
              </button>
              {supportsFast(advertised, provider, item.model) &&
                <FastToggle id={row + "-fast"} active={item.fast} onChange={fast => configure({ fast })} />}
            </div>
          </li>
        );
      })}
    </ul>
    {menu?.kind === "provider" && menuItem && menuProps ? (
      <ContextMenu id={id + "-provider-menu"} label="Queued provider" {...menuProps}>
        <ContextMenuItem id={id + "-provider-follow"} label="Follow chat"
          title="Use the provider in effect when this message runs."
          trailing={!menuItem.provider ? <Check id={id + "-follow-check"} className="size-3.5" /> : null}
          onClick={() => pick({ provider: null })} />
        {agents.map(name => (
          <ContextMenuItem id={domId(id + "-provider-choice", name)} key={name}
            icon={hasAgentBrand(name) ? <AgentBrandIcon id={domId(id + "-provider-icon", name)} agent={name} /> : <Sparkles />}
            label={labelOf(name)}
            title={"Continue the chat on " + labelOf(name) + " from this message, sharing recent chat text."}
            trailing={menuItem.provider === name ? <Check id={id + "-provider-check"} className="size-3.5" /> : null}
            onClick={() => pick({ provider: name })} />
        ))}
      </ContextMenu>
    ) : null}
    {menu?.kind === "thinking" && menuItem && menuProps ? (
      <ContextMenu id={id + "-thinking-menu"} label="Thinking" {...menuProps}>
        <ContextMenuItem
          id={id + "-thinking-default"}
          icon={<ThinkingLevelIcon id={id + "-thinking-default-glyph"} />}
          labelClassName={thinkingLevelColor(undefined)}
          label="Default"
          title={`Leave the thinking level to ${labelOf(menuAgent)}.`}
          trailing={!menuItem.thinking ? <Check id={id + "-thinking-default-check"} className="size-3.5 text-zinc-300" /> : null}
          onClick={() => pick({ thinking: null })}
        />
        {THINKING_LEVELS.map((level) => {
          const unavailable = offered != null && !offered.includes(level.id);
          return (
            <ContextMenuItem
              id={id + "-thinking-" + level.id}
              key={level.id}
              icon={<ThinkingLevelIcon id={id + "-thinking-" + level.id + "-glyph"} level={level.id} />}
              labelClassName={thinkingLevelColor(level.id)}
              label={level.label}
              disabled={unavailable}
              title={unavailable ? `${level.label} is not available for this model.` : undefined}
              trailing={level.id === menuItem.thinking && !unavailable ? <Check id={id + "-thinking-" + level.id + "-check"} className="size-3.5 text-zinc-300" /> : null}
              onClick={() => pick({ thinking: level.id })}
            />
          );
        })}
      </ContextMenu>
    ) : null}
    {menu?.kind === "mode" && menuItem && menuProps ? (
      <ContextMenu id={id + "-mode-menu"} label="Work mode" {...menuProps}>
        {catalogWorkModes().map((mode) => (
          <ContextMenuItem
            id={id + "-mode-" + mode.id}
            key={mode.id}
            icon={<WorkModeIcon id={id + "-mode-" + mode.id + "-glyph"} mode={mode.id} className={workModeColor(mode.id)} />}
            labelClassName={workModeColor(mode.id)}
            label={mode.label}
            title={mode.hint}
            trailing={mode.id === menuItem.workMode ? <Check id={id + "-mode-" + mode.id + "-check"} className="size-3.5 text-zinc-300" /> : null}
            onClick={() => pick({ workMode: mode.id })}
          />
        ))}
      </ContextMenu>
    ) : null}
    </>
  );
});
