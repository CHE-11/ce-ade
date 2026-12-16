import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../../lib/cn";
import { clampMenuToViewport } from "../../ContextMenu";
import type { ProjectsTreeView } from "./projects-tree-view";

type Anchor = { x: number; y: number; right: number };

type Props = {
  anchor: Anchor;
  view: ProjectsTreeView;
  singleOpen: boolean;
  onClose: () => void;
  onView: (patch: Partial<ProjectsTreeView>) => void;
  onToggleAllProjects: () => void;
  onSingleOpen: () => void;
};

export function ProjectsTreeSettings({ anchor, view, singleOpen, onClose, onView, onToggleAllProjects, onSingleOpen }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState(() => clampMenuToViewport(anchor.right - 288, anchor.y, 288, 420));

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    let left = anchor.x;
    if (left + rect.width > window.innerWidth - 8) left = anchor.right - rect.width;
    setPoint(clampMenuToViewport(left, anchor.y, rect.width, rect.height));
    panel.focus();
  }, [anchor]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target)) return;
      if (document.getElementById("projects-tree-settings")?.contains(target)) return;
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
  }, [onClose]);

  return createPortal(
    <div
      id="projects-tree-settings-popover"
      ref={panelRef}
      role="dialog"
      aria-label="Project tree settings"
      tabIndex={-1}
      data-covers-browser=""
      className="fixed z-50 max-h-[calc(100vh-16px)] w-72 overflow-y-auto rounded-md border border-zinc-700 bg-zinc-900 p-2 shadow-2xl outline-none"
      style={{ left: point.left, top: point.top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div id="projects-tree-settings-layouts" className="flex flex-col gap-2">
        <Choice
          id="projects-tree-settings-tabs"
          label="Tabs and agents"
          hint="Split keeps file tabs under Open tabs. Flat lists file tabs and chats together."
          value={view.tabs}
          disabled={view.agentsOnly}
          options={[
            { id: "split", label: "Split" },
            { id: "flat", label: "Flat" },
          ]}
          onChange={(tabs) => onView({ tabs })}
        />
        <Choice
          id="projects-tree-settings-agents"
          label="Group by provider"
          hint="By provider nests chats under each agent. Flat lists every chat together."
          value={view.agents}
          options={[
            { id: "provider", label: "By provider" },
            { id: "flat", label: "Flat" },
          ]}
          onChange={(agents) => onView({ agents })}
        />
        <Choice
          id="projects-tree-settings-chat-age"
          label="Chat activity"
          hint="Older chats stay in history. Open chats and chats needing attention stay visible."
          value={view.chatAge}
          options={[
            { id: "all", label: "All chats" },
            { id: "30", label: "Last 30 days" },
            { id: "90", label: "Last 90 days" },
          ]}
          onChange={(chatAge) => onView({ chatAge })}
        />
      </div>
      <div id="projects-tree-settings-separator" className="my-2 h-px bg-zinc-800" />
      <div id="projects-tree-settings-toggles" className="flex flex-col gap-2">
        <Toggle
          id="projects-tree-settings-agents-only"
          label="Hide file tabs"
          hint="Hide file tabs in this tree. They stay open in the editor."
          checked={view.agentsOnly}
          onChange={() => onView({ agentsOnly: !view.agentsOnly })}
        />
        <Toggle
          id="projects-tree-settings-hide-terminals"
          label="Hide terminals"
          hint="Hide terminals in this tree. They stay open in the editor and bottom panel."
          checked={view.hideTerminals}
          onChange={() => onView({ hideTerminals: !view.hideTerminals })}
        />
        <Toggle
          id="projects-tree-settings-show-focus"
          label="Show Focus"
          hint="Rank chat and terminal activity using AI Gateway while expanded."
          checked={view.showFocus}
          onChange={() => onView({ showFocus: !view.showFocus })}
        />
        <Toggle
          id="projects-tree-settings-show-all-projects"
          label="Show All Projects"
          hint="Show the All Projects entry in this tree."
          checked={view.showAllProjects}
          onChange={onToggleAllProjects}
        />
        <Toggle
          id="projects-tree-settings-hide-group-chats"
          label="Hide group chats"
          hint="Hide group chat entries in this tree."
          checked={view.hideGroupChats}
          onChange={() => onView({ hideGroupChats: !view.hideGroupChats })}
        />
        <Toggle
          id="projects-tree-settings-single"
          label="One at a time"
          hint="Opening a project collapses the others."
          checked={singleOpen}
          onChange={onSingleOpen}
        />
        <Toggle
          id="projects-tree-settings-details"
          label="Chat details"
          hint="Wrap the full chat name onto more than one line."
          checked={view.chatDetails}
          onChange={() => onView({ chatDetails: !view.chatDetails })}
        />
        <Toggle
          id="projects-tree-settings-pinned"
          label="Pinned first"
          hint="Pinned projects stay above the others."
          checked={view.pinnedFirst}
          onChange={() => onView({ pinnedFirst: !view.pinnedFirst })}
        />
        <Toggle
          id="projects-tree-settings-recent"
          label="Recent first"
          hint="Projects you opened last stay at the top."
          checked={view.recentFirst}
          onChange={() => onView({ recentFirst: !view.recentFirst })}
        />
        <Toggle
          id="projects-tree-settings-running"
          label="Running first"
          hint="Running chats stay above the others."
          checked={view.runningFirst}
          onChange={() => onView({ runningFirst: !view.runningFirst })}
        />
      </div>
    </div>,
    document.body,
  );
}

function Choice<T extends string>({
  id,
  label,
  hint,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: T;
  options: { id: T; label: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div id={id} className={cn(disabled && "opacity-40")}>
      <div id={`${id}-label`} className="text-[11px] font-medium text-zinc-200">
        {label}
      </div>
      <p id={`${id}-hint`} className="mt-0.5 text-[10px] leading-4 text-zinc-500">
        {hint}
      </p>
      <div id={`${id}-options`} className="mt-1.5 flex rounded-md border border-zinc-700 p-0.5">
        {options.map((option) => (
          <button
            id={`${id}-${option.id}`}
            key={option.id}
            type="button"
            aria-pressed={value === option.id}
            disabled={disabled}
            onClick={() => onChange(option.id)}
            className={cn(
              "min-h-6 flex-1 rounded px-1 text-[11px] disabled:pointer-events-none",
              value === option.id ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Toggle({ id, label, hint, checked, onChange }: { id: string; label: string; hint: string; checked: boolean; onChange: () => void }) {
  return (
    <label id={id} className="flex cursor-pointer items-start gap-2">
      <input
        id={`${id}-input`}
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="mt-0.5 size-3.5 shrink-0 accent-sky-500"
      />
      <span id={`${id}-text`}>
        <span id={`${id}-label`} className="block text-[11px] text-zinc-200">
          {label}
        </span>
        <span id={`${id}-hint`} className="block text-[10px] leading-4 text-zinc-500">
          {hint}
        </span>
      </span>
    </label>
  );
}
