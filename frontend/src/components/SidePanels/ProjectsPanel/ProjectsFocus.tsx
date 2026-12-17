import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleAlert, CircleCheck, Cpu, MessageCircleQuestion, RefreshCw, X } from "lucide-react";
import { CompletionModelSelector } from "../../Settings/CompletionModelSelector";
import { AgentPlanIcon } from "../../Agent/AgentPlanIcon";
import { generateFocus } from "../../../lib/ai-chat-gateway";
import { cn } from "../../../lib/cn";
import { focusDelay, focusPrompt, focusRows, scheduleFocus, type FocusItem } from "../../../lib/projects-focus";
import { useSettings } from "../../../lib/stores/settings";
import { Splitter } from "../../Splitter";
import type { ProjectsTreeView } from "./projects-tree-view";

type Props = {
  visible: boolean;
  items: FocusItem[];
  planCount: number;
  view: ProjectsTreeView;
  onView: (patch: Partial<ProjectsTreeView>) => void;
};

export function ProjectsFocus({ visible, items, planCount, view, onView }: Props) {
  const defaultModel = useSettings(state => state.aiChat.models.vercel || state.editor.completionModel);
  const model = view.focusModel || defaultModel;
  const picker = useRef<HTMLDivElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const [max, setMax] = useState(150);
  const [drag, setDrag] = useState<number>();
  const [refresh, setRefresh] = useState(0);
  const manual = useRef(false);
  const lastStart = useRef(0);
  const [result, setResult] = useState({ key: "", raw: "" });
  const [pending, setPending] = useState("");
  const collapsed = !visible || view.focusCollapsed;
  const height = Math.min(max, drag ?? view.focusHeight);
  const prompt = items.length && !collapsed ? focusPrompt(items) : "";
  const key = prompt && model ? JSON.stringify([model, prompt, items.map(item => item.key)]) : "";
  const { rows, local } = focusRows(items, key === result.key ? result.raw : "");
  const busy = Boolean(key && pending === key);

  useEffect(() => {
    const parent = panel.current?.parentElement;
    if (!parent || collapsed) return;
    const observer = new ResizeObserver(([entry]) => setMax(Math.max(72, Math.floor(entry.contentRect.height * 0.5))));
    observer.observe(parent);
    return () => observer.disconnect();
  }, [collapsed]);

  useEffect(() => {
    const force = manual.current;
    manual.current = false;
    setPending("");
    const delay = focusDelay(key, result.key, force, lastStart.current);
    if (delay === null) return;
    return scheduleFocus(
      signal => generateFocus(model, prompt, signal),
      delay,
      () => {
        lastStart.current = Date.now();
        setPending(key);
      },
      raw => {
        setResult({ key, raw });
        setPending("");
      },
    );
  }, [key, prompt, model, refresh, result.key]);

  if (!visible) return null;
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const button = "rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:ring-1 focus-visible:ring-sky-400";
  return (
    <>
      {!collapsed && <Splitter id="projects-focus-splitter" orientation="horizontal" invert label="Resize Focus"
        min={72} max={max} size={height} onResize={setDrag}
        onCommit={focusHeight => { setDrag(undefined); onView({ focusHeight }); }}
        onReset={() => onView({ focusHeight: 150 })} />}
      <section id="projects-focus" aria-label="Focus" className={cn("flex min-h-0 flex-col overflow-hidden text-xs", collapsed && "shrink-0 border-t border-zinc-800")}
        ref={panel} style={collapsed ? undefined : { height, maxHeight: "50%" }}>
        <div id="projects-focus-header" className="flex h-7 shrink-0 items-center gap-1 px-1">
          <button id="projects-focus-toggle" type="button" aria-expanded={!collapsed}
            title="Focus uses AI Gateway to rank project names, chat titles, task names and statuses while expanded"
            className={cn(button, "flex min-w-0 flex-1 items-center gap-1 font-medium text-zinc-300")}
            onClick={() => onView({ focusCollapsed: !collapsed })}>
            <Chevron id="projects-focus-chevron" size={13} /> Focus
            {planCount > 0 && (
              <span id="projects-focus-plans" role="status" className="flex min-w-0 items-center gap-1 text-yellow-400"
                title={planCount === 1 ? "1 plan awaiting review" : `${planCount} plans awaiting review`}>
                <AgentPlanIcon id="projects-focus-plans-icon" />
                <span id="projects-focus-plans-count" className="truncate">{planCount} {planCount === 1 ? "plan" : "plans"}</span>
              </span>
            )}
          </button>
          {!collapsed && local && rows.length > 0 && !busy && (
            <span id="projects-focus-local" className="text-[10px] text-zinc-500"
              title="Local priority order. Choose a Focus model and set a gateway key in AI Chat settings, or refresh to retry.">Local</span>
          )}
          <button id="projects-focus-model-button" type="button" popoverTarget="projects-focus-model-panel"
            aria-label="Choose Focus model" aria-haspopup="dialog" title={model ? `Focus model: ${model}` : "Choose Focus model"}
            className={cn(button, "flex min-w-0 max-w-[40%] items-center gap-1 text-[11px]")}
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              if (!picker.current) return;
              picker.current.style.left = `clamp(8px, ${rect.left}px, 100vw - 20rem - 8px)`;
              picker.current.style.bottom = `${window.innerHeight - rect.top + 4}px`;
            }}>
            <Cpu id="projects-focus-model-icon" size={12} className="shrink-0" />
            <span id="projects-focus-model-name" className="truncate">{model?.split("/").pop() || "Model"}</span>
          </button>
          <div id="projects-focus-model-panel" ref={picker} popover="auto" role="dialog"
            aria-labelledby="projects-focus-model-label" onToggle={event => setPickerOpen(event.currentTarget.matches(":popover-open"))}
            className="fixed inset-auto m-0 w-80 max-w-[calc(100vw-1rem)] overflow-visible rounded-lg border border-zinc-700 bg-zinc-900 p-3 text-xs text-zinc-200 shadow-xl">
            <label id="projects-focus-model-label" htmlFor="projects-focus-model" className="mb-2 block font-medium">Focus model</label>
            {pickerOpen && <CompletionModelSelector id="projects-focus-model" dense disabled={false}
              value={view.focusModel} emptyLabel={defaultModel ? `Automatic (${defaultModel})` : "Automatic"}
              onChange={focusModel => {
                if ((focusModel || defaultModel) !== model && !collapsed) manual.current = true;
                onView({ focusModel });
                picker.current?.hidePopover();
              }} />}
          </div>
          {!collapsed && <button id="projects-focus-refresh" type="button" aria-label="Refresh Focus" title="Refresh Focus"
            disabled={busy || !key} className={cn(button, "disabled:opacity-50")}
            onClick={() => { manual.current = true; setRefresh(value => value + 1); }}>
            <RefreshCw id="projects-focus-refresh-icon" size={12} className={cn(busy && "animate-spin")} />
          </button>}
          <button id="projects-focus-hide" type="button" title="Hide Focus · Restore in Projects settings" aria-label="Hide Focus"
            className={button} onClick={() => onView({ showFocus: false })}>
            <X id="projects-focus-hide-icon" size={13} />
          </button>
        </div>
        {!collapsed && <div id="projects-focus-list" data-panel-scroll="" aria-busy={busy} className="min-h-0 flex-1 overflow-y-auto px-1 pb-1">
          {!rows.length && <p id="projects-focus-empty" className="px-2 py-3 text-zinc-500">You're all caught up</p>}
          {rows.map(({ item, action }, index) => {
            const id = "projects-focus-item-" + index;
            const failed = item.status === "failure";
            const complete = item.status === "complete";
            const Icon = failed ? CircleAlert : complete ? CircleCheck : MessageCircleQuestion;
            const title = (item.displayTitle ?? item.title) + (failed ? " failed" : complete ? " complete" : "");
            return (
              <button id={id} key={item.key} type="button" onClick={() => void item.open()}
                title={item.project + " · " + title + " — " + action}
                className={cn(button, "flex w-full items-start gap-2 px-2 text-left focus-visible:ring-inset")}>
                {item.status === "plan" ? <AgentPlanIcon id={id + "-icon"} size={13} className="mt-0.5" /> :
                  <Icon id={id + "-icon"} size={13} className={cn("mt-0.5 shrink-0", failed ? "text-red-400" : complete ? "text-emerald-400" : "text-amber-400")} />}
                <span id={id + "-content"} className="min-w-0 flex-1">
                  <span id={id + "-title"} className="block truncate text-zinc-200">{title}</span>
                  <span id={id + "-project"} className="block truncate text-[11px] text-zinc-400">
                    {item.kind === "terminal" ? "Terminal" : "Chat"} · {item.project}
                  </span>
                </span>
                <span id={id + "-action"} className="text-[11px] text-sky-400">{action}</span>
              </button>
            );
          })}
        </div>}
      </section>
    </>
  );
}
