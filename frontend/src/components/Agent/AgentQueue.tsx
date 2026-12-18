import { ArrowUp, Check, GripVertical, Pencil, X } from "lucide-react";
import { memo, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { displayMentions } from "../../lib/agent-mentions";
import { cn } from "../../lib/cn";
import { useAgents, type SessionState } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";
import { domId } from "../../lib/tree";

import { THINKING_LEVELS, isThinkingLevel } from "../../lib/agent-models";
import { WORK_MODES, workModeOf } from "../../lib/agent-work-modes";
import { supportsFast } from "../../lib/fast-mode";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { FastToggle } from "../FastToggle";
import { ModelCombobox } from "../Settings/ModelCombobox";
import { useAgentComposerModels } from "./useAgentComposerModels";

type QueueTarget = { agent: string; session: string };
type QueueProps = {
  id: string;
  queue: SessionState["queue"];
  target: QueueTarget;
  project: string | null;
  recordId: SessionState["recordId"];
};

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

export const AgentQueue = memo(function AgentQueue({ id, queue, target, project, recordId }: QueueProps) {
  const { agent } = target;
  const hiddenModels = useSettings(state => state.agents.hiddenModels?.[agent]);
  const advertised = useAgentCatalog(state => state.advertised);
  const freeHand = agent.startsWith("freehand-wsl-");
  const { accessible, catalog, modelsLoading } = useAgentComposerModels({
    agent, project, session: { name: target.session, recordId }, model: "", hiddenModels, running: true, visible: false,
  });
  const sendKey = useSettings((state) => state.chat.sendKey);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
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
    if (!trimmed && (queued?.media.length ?? 0) === 0) return;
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
      if (!trimmed && (queued?.media.length ?? 0) === 0) return;
      if (trimmed !== queued?.text) useAgents.getState().updateQueued(turnId, trimmed, target);
      closeEdit();
    }
    useAgents.getState().sendQueuedNow(turnId, target);
  };

  const remove = (turnId: string) => {
    if (editingRef.current === turnId) closeEdit();
    useAgents.getState().removeQueued(turnId, target);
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
    <ul id={id} ref={listRef} aria-label="Queued messages" className="mb-1.5 flex max-h-40 flex-col gap-1 overflow-y-auto">
      {queue.map((item, index) => {
        const editing = editingId === item.turnId;
        const row = domId("agent-queue-item", item.turnId);
        const configure = (changes: Parameters<ReturnType<typeof useAgents.getState>["configureQueued"]>[1]) =>
          useAgents.getState().configureQueued(item.turnId, changes, target);
        const modeLocked = Boolean(item.modeCommand || item.buildPlan || item.swarm?.resumeFrom || item.isAutoFix || item.handoff);
        return (
          <li
            id={row}
            key={item.turnId}
            data-queue-turn={item.turnId}
            className={cn(
              "flex shrink-0 flex-wrap items-center gap-0.5 rounded bg-zinc-900 px-1 py-0.5 text-[11px] text-zinc-400 select-none",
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
                  {(item.text ? displayMentions(item.text) : "") || item.media.map((file) => file.name).join(", ")}
                </span>
              </button>
            )}
            <div id={domId("agent-queue-actions", item.turnId)} className="flex shrink-0 items-center">
              <button
                id={domId("agent-queue-send", item.turnId)}
                type="button"
                title="Send now"
                aria-label="Send now"
                disabled={editing && !draft.trim() && item.media.length === 0}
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
                  disabled={!draft.trim()}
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
            <div id={row + "-options"} className="flex min-w-0 basis-full flex-wrap items-center gap-1 pl-6">
              <span id={row + "-provider"} className="max-w-28 truncate text-zinc-500" title={agent}>{agent}</span>
              <select id={row + "-mode"} aria-label="Queued work mode" value={item.workMode} disabled={modeLocked}
                title={item.modeCommand ? "Edit the slash command to change mode" : workModeOf(item.workMode).label}
                className="rounded bg-zinc-900 text-sky-300 hover:bg-zinc-800"
                onChange={event => configure({ workMode: workModeOf(event.target.value).id })}>
                {WORK_MODES.map(mode => <option id={row + "-mode-" + mode.id} key={mode.id} value={mode.id}>{mode.label}</option>)}
              </select>
              {!freeHand && <>
                {item.workMode === "cheap" && <span id={row + "-cap"} title="Maximum model and thinking level">Max</span>}
                <ModelCombobox id={row + "-model"} compact value={item.model} models={catalog} loading={modelsLoading}
                  disabled={false} allowCustom={accessible == null} title={item.model || "Provider default"}
                  onChange={model => configure({ model })} />
                <select id={row + "-thinking"} aria-label="Queued thinking level" title="Thinking level"
                  className="rounded bg-zinc-900 hover:bg-zinc-800" value={item.thinking ?? ""}
                  onChange={({ target: { value } }) => configure({ thinking: isThinkingLevel(value) ? value : null })}>
                  <option id={row + "-default"} value="">Auto think</option>
                  {THINKING_LEVELS.map(level => <option id={row + "-think-" + level.id} key={level.id} value={level.id}>{level.label}</option>)}
                </select>
                {supportsFast(advertised, agent, item.model) &&
                  <FastToggle id={row + "-fast"} active={item.fast} onChange={fast => configure({ fast })} />}
              </>}
            </div>
          </li>
        );
      })}
    </ul>
  );
});
