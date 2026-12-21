import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../../lib/cn";
import { SettingsSwitch } from "../../Settings/SettingsSwitch";
import { clampMenuToViewport } from "../../ContextMenu";
import type { ProjectsTreeView } from "./projects-tree-view";

const panelWidth = 200;

type Anchor = { x: number; y: number; right: number };

type Props = {
  anchor: Anchor;
  view: ProjectsTreeView;
  singleOpen: boolean;
  onClose: () => void;
  onView: (patch: Partial<ProjectsTreeView>) => void;
  onSingleOpen: () => void;
};

export function ProjectsTreeSettings({ anchor, view, singleOpen, onClose, onView, onSingleOpen }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState(() => clampMenuToViewport(anchor.right - panelWidth, anchor.y, panelWidth, 420));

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
      document.getElementById("projects-tree-settings")?.focus();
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
      className="fixed z-50 max-h-[calc(100vh-16px)] max-w-[calc(100vw-16px)] overflow-y-auto rounded-md border border-zinc-700 bg-zinc-900 p-2 shadow-2xl outline-none"
      style={{ width: panelWidth, left: point.left, top: point.top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div id="projects-tree-settings-layouts" className="flex flex-col gap-2">
        <Choice
          id="projects-tree-settings-sort"
          label="Sort projects"
          value={view.recentFirst ? "recent" : "alphabetical"}
          options={[
            { id: "recent", label: "Recent" },
            { id: "alphabetical", label: "A-Z" },
          ]}
          onChange={(sort) => onView({ recentFirst: sort === "recent" })}
        />
        <Choice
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
          id="projects-tree-settings-agents"
          label="Agent Grouping"
          value={view.agents}
          options={[
            { id: "provider", label: "By provider" },
            { id: "flat", label: "Flat" },
          ]}
          onChange={(agents) => onView({ agents })}
        />
        <Choice
          id="projects-tree-settings-chat-sort"
          label="Inside project sorting"
          value={view.chatSort}
          options={[
            { id: "recent", label: "Last Modified", title: "Show the most recently modified chats first" },
            { id: "creation", label: "Creation", title: "Show the newest chats first by creation date" },
            { id: "name", label: "Name (A-Z)", title: "Sort chats by name from A to Z" },
            { id: "nameDesc", label: "Name (Z-A)", title: "Sort chats by name from Z to A" },
          ]}
          onChange={(chatSort) => onView({ chatSort })}
        />
      </div>
      <div id="projects-tree-settings-separator" className="my-2 h-px bg-zinc-800" />
      <div id="projects-tree-settings-toggles" className="flex flex-col gap-2">
        <Toggle
          id="projects-tree-settings-agents-only"
          label="Hide file tabs"
          checked={view.agentsOnly}
          onChange={() => onView({ agentsOnly: !view.agentsOnly })}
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
          label="One Project Open at a time"
          checked={singleOpen}
          onChange={onSingleOpen}
        />
        <Toggle
          id="projects-tree-settings-details"
          label="More Chat Details"
          checked={view.chatDetails}
          onChange={() => onView({ chatDetails: !view.chatDetails })}
        />
      </div>
    </div>,
    document.body,
  );
}

function Choice<T extends string>({
  id,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: T;
  options: { id: T; label: string; title?: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div id={id} className={cn(disabled && "opacity-40")}>
      <div id={`${id}-label`} className="text-[11px] font-medium text-zinc-200">
        {label}
      </div>
      <div
        id={`${id}-options`}
        role="group"
        aria-labelledby={`${id}-label`}
        className={cn(
          "mt-1.5 grid grid-cols-2 rounded-md border border-zinc-700 p-0.5",
          options.length === 4 && [
            "relative gap-1 before:absolute before:inset-y-1 before:left-1/2 before:w-px before:bg-zinc-700/60",
            "after:absolute after:inset-x-1 after:top-1/2 after:h-px after:bg-zinc-700/60",
          ],
        )}
      >
        {options.map((option) => (
          <button
            id={`${id}-${option.id}`}
            key={option.id}
            type="button"
            aria-pressed={value === option.id}
            title={option.title}
            disabled={disabled}
            onClick={() => onChange(option.id)}
            className={cn(
              "min-h-6 rounded px-1 focus-visible:outline-1 focus-visible:outline-sky-400 disabled:pointer-events-none",
              options.length === 4 ? "text-[10px]!" : "text-[11px]",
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

function Toggle({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: () => void }) {
  return (
    <label id={id} className="flex cursor-pointer items-center gap-2">
      <SettingsSwitch id={`${id}-input`} checked={checked} onChange={onChange} />
      <span id={`${id}-label`} className="text-[11px] text-zinc-200">
        {label}
      </span>
    </label>
  );
}
