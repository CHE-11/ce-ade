import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useComputerViewAvailable } from "./useProjectsTreeView";
import { cn } from "../../../lib/cn";
import { usePrompts } from "../../../lib/editor-actions";
import { patchAppSettings } from "../../../lib/git-client";
import { publishProjectsMetrics, useProjectsMetrics } from "../../../lib/projects-metrics";
import { messageOf } from "../../../lib/tree";
import { Check, ChevronRight } from "lucide-react";
import { clampMenuToViewport } from "../../ContextMenu";
import type { ProjectsTreeView } from "./projects-tree-view";

const panelWidth = 290;
const rowClass =
  "flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-none disabled:opacity-40 disabled:hover:bg-transparent";

type Anchor = { x: number; y: number };

type Props = {
  /** The button that opens this popover. It takes focus back on Escape. */
  triggerId?: string;
  anchor: Anchor;
  view: ProjectsTreeView;
  singleOpen: boolean;
  onClose: () => void;
  onView: (patch: Partial<ProjectsTreeView>) => void;
  onSingleOpen: () => void;
};

export function ProjectsTreeSettings({ triggerId = "projects-tree-settings", anchor, view, singleOpen, onClose, onView, onSingleOpen }: Props) {
  const available = useComputerViewAvailable();
  const panelRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [point, setPoint] = useState(() => clampMenuToViewport(anchor.x - panelWidth / 2, anchor.y, panelWidth, 420));

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const position = () => {
      const { width, height } = panel.getBoundingClientRect();
      setPoint(clampMenuToViewport(anchor.x - width / 2, anchor.y, width, height));
    };
    position();
    panel.focus();
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [anchor]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (expanded) {
        setExpanded(null);
        document.getElementById(expanded)?.focus();
        return;
      }
      onClose();
      document.getElementById(triggerId)?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target)) return;
      if (document.getElementById(triggerId)?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("resize", onClose);
    };
  }, [expanded, onClose, triggerId]);

  return createPortal(
    <div
      id="projects-tree-settings-popover"
      ref={panelRef}
      role="dialog"
      aria-label="Project tree settings"
      tabIndex={-1}
      data-covers-browser=""
      className="fixed z-50 max-h-[calc(100vh-16px)] max-w-[calc(100vw-16px)] overflow-y-auto rounded-[10px] border border-zinc-700/60 bg-zinc-900 p-1 text-[13px] text-zinc-100 shadow-lg outline-none"
      style={{ width: panelWidth, left: point.left, top: point.top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div id="projects-tree-settings-layouts">
        <Choice
          expanded={expanded}
          onExpand={setExpanded}
          id="projects-tree-settings-computer"
          label="Computer view"
          disabled={!available}
          disabledHint="Set up a relay and pair another computer in Connect."
          value={available ? view.computerView : "selector"}
          options={[
            { id: "selector", label: "Selector" },
            { id: "flat", label: "Flat list" },
            { id: "grouped", label: "Group by computer" },
          ]}
          onChange={(computerView) => {
            onView({ computerView });
            onClose();
            // Switching between trees may replace the trigger. Only restore
            // focus if the user hasn't already moved on to another control.
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) document.getElementById(triggerId)?.focus();
            });
          }}
        />
        <Choice
          expanded={expanded}
          onExpand={setExpanded}
          id="projects-tree-settings-sort"
          label="Sort projects"
          value={view.projectSort}
          options={[
            { id: "recent", label: "Recent" },
            { id: "alphabetical", label: "A-Z" },
            { id: "manual", label: "Manual", title: "Drag projects or use Alt + Up/Down to reorder. New projects follow in A-Z order." },
          ]}
          onChange={(projectSort) => onView({ projectSort })}
        />
        <Choice
          expanded={expanded}
          onExpand={setExpanded}
          id="projects-tree-settings-tabs"
          label="Tabs and agents"
          value={view.tabs}
          disabled={view.agentsOnly}
          options={[
            { id: "split", label: "Split" },
            { id: "flat", label: "Flat" },
          ]}
          onChange={(tabs) => onView({ tabs })}
        />
        <Choice
          expanded={expanded}
          onExpand={setExpanded}
          id="projects-tree-settings-agents"
          label="Agent grouping"
          value={view.agents}
          options={[
            { id: "provider", label: "By Harness" },
            { id: "computer", label: "By Computer", title: "Group chats by computer inside each project. Choose All computers to see them together." },
            { id: "flat", label: "Flat" },
          ]}
          onChange={(agents) => onView({ agents })}
        />
        <Choice
          expanded={expanded}
          onExpand={setExpanded}
          id="projects-tree-settings-chat-sort"
          label="Sort chats"
          value={view.chatSort}
          options={[
            { id: "recent", label: "Last modified", title: "Show the most recently modified chats first" },
            { id: "creation", label: "Creation", title: "Show the newest chats first by creation date" },
            { id: "tab", label: "Tab order", title: "Show open chats left to right, top to bottom, then other chats by name (A-Z)" },
            { id: "manual", label: "Manual", title: "Drag chats or use Alt + Up/Down to reorder. Unarranged chats follow, oldest modified first." },
            { id: "name", label: "Name (A-Z)", title: "Sort chats by name from A to Z" },
            { id: "nameDesc", label: "Name (Z-A)", title: "Sort chats by name from Z to A" },
          ]}
          onChange={(chatSort) => onView({ chatSort })}
        />
      </div>
      <div id="projects-tree-settings-separator" className="-mx-1 my-1 h-px bg-zinc-700/50" />
      <div id="projects-tree-settings-toggles">
        <Toggle
          id="projects-tree-settings-agents-only"
          label="Hide file tabs"
          checked={view.agentsOnly}
          onChange={() => {
            setExpanded(null);
            onView({ agentsOnly: !view.agentsOnly });
          }}
        />
        <Toggle
          id="projects-tree-settings-hide-terminals"
          label="Hide terminals"
          checked={view.hideTerminals}
          onChange={() => onView({ hideTerminals: !view.hideTerminals })}
        />
        <Toggle
          id="projects-tree-settings-show-focus"
          label="Show Focus"
          checked={view.showFocus}
          onChange={() => onView({ showFocus: !view.showFocus })}
        />
        <Toggle
          id="projects-tree-settings-single"
          label="One project open at a time"
          checked={singleOpen}
          onChange={onSingleOpen}
        />
        <Toggle
          id="projects-tree-settings-running-first"
          label="Show running chats first"
          checked={view.runningFirst}
          onChange={() => onView({ runningFirst: !view.runningFirst })}
        />
        <Toggle
          id="projects-tree-settings-details"
          label="More chat details"
          checked={view.chatDetails}
          onChange={() => onView({ chatDetails: !view.chatDetails })}
        />
        <Toggle
          id="projects-tree-settings-alternating-rows"
          label="Alternating row colors"
          checked={view.alternatingRows}
          onChange={() => onView({ alternatingRows: !view.alternatingRows })}
        />
      </div>
      <ProjectBottomPadding />
    </div>,
    document.body,
  );
}

const paddingOptions = [
  { label: "None", value: 0 },
  { label: "Small", value: 10 },
  { label: "Medium", value: 20 },
  { label: "Large", value: 40 },
] as const;

// Keep rapid arrow-key changes in order, even if the popover closes.
let paddingSave = Promise.resolve();
function saveBottomPadding(bottomPadding: number) {
  paddingSave = paddingSave.then(async () => {
    const metrics = useProjectsMetrics.getState();
    publishProjectsMetrics({ ...metrics, bottomPadding });
    try {
      await patchAppSettings({ projectsBottomPadding: bottomPadding });
    } catch (error) {
      const current = useProjectsMetrics.getState();
      if (current.bottomPadding === bottomPadding) {
        publishProjectsMetrics({ ...current, bottomPadding: metrics.bottomPadding });
      }
      usePrompts.getState().setNotice(messageOf(error));
    }
  });
}

function ProjectBottomPadding() {
  const padding = useProjectsMetrics((metrics) => metrics.bottomPadding);
  const id = "projects-tree-settings-bottom-padding";
  return (
    <fieldset id={id} className="mt-1 min-w-0 px-2.5 pb-2">
      <legend id={`${id}-label`} className="mb-1.5 w-full">
        Project Bottom Padding
        <span id={`${id}-value`} className="float-right text-zinc-400 tabular-nums">{padding}px</span>
      </legend>
      <div id={`${id}-options`} className="grid grid-cols-4 rounded-md bg-zinc-950 p-0.5">
        {paddingOptions.map(({ label, value }) => (
          <label
            id={`${id}-${value}-label`}
            key={value}
            title={`${value}px`}
            className="relative flex h-7 cursor-pointer items-center justify-center rounded text-xs text-zinc-400 hover:text-zinc-100 has-checked:bg-zinc-800 has-checked:font-medium has-checked:text-zinc-100 has-focus-visible:outline-1 has-focus-visible:outline-sky-500"
          >
            <input
              id={`${id}-${value}`}
              className="sr-only"
              type="radio"
              name={id}
              checked={padding === value}
              onChange={() => saveBottomPadding(value)}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Choice<T extends string>({
  id,
  label,
  value,
  options,
  expanded,
  onExpand,
  disabled,
  disabledHint,
  onChange,
}: {
  id: string;
  label: string;
  value: T;
  expanded: string | null;
  onExpand: (id: string | null) => void;
  options: { id: T; label: string; title?: string }[];
  disabled?: boolean;
  disabledHint?: string;
  onChange: (value: T) => void;
}) {
  const open = !disabled && expanded === id;
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        id={id}
        ref={trigger}
        type="button"
        disabled={disabled}
        title={disabled ? disabledHint : undefined}
        aria-expanded={open}
        aria-controls={open ? `${id}-options` : undefined}
        className={cn(rowClass, open && "bg-zinc-800")}
        onClick={() => onExpand(open ? null : id)}
      >
        <span id={`${id}-label`}>{label}</span>
        <span className="flex items-center gap-1.5 text-zinc-400">
          {options.find((option) => option.id === value)?.label}
          <ChevronRight size={14} strokeWidth={1.5} className={cn(open && "rotate-90")} />
        </span>
      </button>
      {open && (
        <div id={`${id}-options`} role="group" aria-labelledby={`${id}-label`}
          className="my-1 ml-3 border-l border-zinc-700/60 pl-1 text-zinc-300">
          {options.map((option) => (
            <button
              id={`${id}-${option.id}`}
              key={option.id}
              type="button"
              aria-pressed={value === option.id}
              title={option.title}
              className={rowClass}
              onClick={() => {
                onChange(option.id);
                onExpand(null);
                trigger.current?.focus();
              }}
            >
              {option.label}
              {value === option.id && <Check size={16} className="text-zinc-400" />}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function Toggle({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: () => void }) {
  return (
    <button id={id} type="button" aria-pressed={checked} className={rowClass} onClick={onChange}>
      <span id={`${id}-label`}>{label}</span>
      {checked && <Check size={16} className="text-zinc-400" />}
    </button>
  );
}
