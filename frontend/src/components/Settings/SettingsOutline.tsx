import {
  Bell,
  Bot,
  Workflow,
  ChevronRight,
  Code2,
  GitBranch,
  Globe,
  Keyboard,
  MessageSquare,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plug,
  Settings2,
  Sparkles,
} from "lucide-react";
import { memo } from "react";
import { cn } from "../../lib/cn";
import { SETTINGS_CATEGORIES, SETTINGS_GROUPS, type SettingsTabId } from "./settings-outline";

export function SettingsCategoryIcon({ id, size = 14, className }: { id: SettingsTabId; size?: number; className?: string }) {
  switch (id) {
    case "app":
      return <Settings2 size={size} className={className} />;
    case "chat-mode":
    case "appearance":
      return <Palette size={size} className={className} />;
    case "notifications":
      return <Bell size={size} className={className} />;
    case "browser":
      return <Globe size={size} className={className} />;
    case "editor":
      return <Code2 size={size} className={className} />;
    case "runner":
      return <Play size={size} className={className} />;
    case "git":
      return <GitBranch size={size} className={className} />;
    case "agent-providers":
    case "agents":
      return <Bot size={size} className={className} />;
    case "decision-models":
      return <Workflow size={size} className={className} />;
    case "chat":
      return <MessageSquare size={size} className={className} />;
    case "aichat":
      return <Sparkles size={size} className={className} />;
    case "mcp":
      return <Plug size={size} className={className} />;
  }
}

type SettingsOutlineProps = {
  activeTab: SettingsTabId;
  activeSectionId: string;
  expandedIds: ReadonlySet<SettingsTabId>;
  dirty: ReadonlySet<SettingsTabId>;
  changedCounts: Readonly<Partial<Record<SettingsTabId, number>>>;
  changedIds: ReadonlySet<string>;
  open: boolean;
  onToggleOpen: () => void;
  onToggleExpand: (categoryId: SettingsTabId) => void;
  onOpen: (categoryId: SettingsTabId, targetId: string) => void;
  onOpenShortcuts: () => void;
};

export const SettingsOutline = memo(function SettingsOutline({
  activeTab,
  activeSectionId,
  expandedIds,
  dirty,
  changedCounts,
  changedIds,
  open,
  onToggleOpen,
  onToggleExpand,
  onOpen,
  onOpenShortcuts,
}: SettingsOutlineProps) {
  if (!open) {
    return (
      <nav
        id="settings-outline"
        aria-label="Settings outline"
        className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-zinc-800 bg-zinc-950/60 py-2"
      >
        <button
          id="settings-outline-expand"
          type="button"
          title="Show navigation"
          aria-label="Show navigation"
          aria-expanded={false}
          aria-controls="settings-outline-tree"
          onClick={onToggleOpen}
          className="mb-1 flex size-7 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <PanelLeftOpen id="settings-outline-expand-icon" size={14} />
        </button>

        <div
          id="settings-outline-rail"
          className="settings-editor-body settings-outline-rail flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-1"
        >
          {SETTINGS_CATEGORIES.map((category) => {
            const selected = activeTab === category.id;
            const hasDot = dirty.has(category.id) || (changedCounts[category.id] ?? 0) > 0;
            return (
              <button
                key={category.id}
                id={`settings-tab-${category.id}`}
                type="button"
                title={category.label}
                aria-label={category.label}
                aria-selected={selected}
                onClick={() => onOpen(category.id, category.id)}
                className={cn(
                  "relative flex size-8 shrink-0 items-center justify-center rounded-md transition-colors",
                  selected ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/40" : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100",
                )}
              >
                <SettingsCategoryIcon id={category.id} size={15} />
                {hasDot ? <span className="absolute top-1 right-1 size-1.5 rounded-full bg-sky-400" /> : null}
              </button>
            );
          })}
        </div>

        <button
          id="settings-outline-shortcuts-rail"
          type="button"
          title="Keyboard Shortcuts"
          aria-label="Keyboard Shortcuts"
          onClick={onOpenShortcuts}
          className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <Keyboard size={15} />
        </button>
      </nav>
    );
  }

  return (
    <nav
      id="settings-outline"
      aria-label="Settings outline"
      className="flex w-80 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950/60"
    >
      <div id="settings-outline-header" className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800/80 px-3">
        <span id="settings-outline-title" className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
          Categories
        </span>
        <button
          id="settings-outline-collapse"
          type="button"
          title="Collapse navigation"
          aria-label="Collapse navigation"
          aria-expanded={true}
          aria-controls="settings-outline-tree"
          onClick={onToggleOpen}
          className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <PanelLeftClose id="settings-outline-collapse-icon" size={14} />
        </button>
      </div>

      <div id="settings-outline-scroll" className="settings-editor-body min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <div id="settings-outline-tree" role="tree" aria-label="Settings" className="flex flex-col gap-3">
          {SETTINGS_GROUPS.map((group) => {
            const items = SETTINGS_CATEGORIES.filter((category) => category.group === group.id);
            return (
              <div key={group.id} className="flex flex-col gap-0.5">
                <p className="px-2 pb-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                  {group.label}
                </p>
                {items.map((category) => {
                  const isActiveTab = activeTab === category.id;
                  const isExpanded = isActiveTab || expandedIds.has(category.id);
                  const modCount = changedCounts[category.id] ?? 0;
                  const isDirty = dirty.has(category.id);
                  const hasSubSections = category.sections.length > 1;

                  return (
                    <div id={`settings-outline-group-${category.id}`} key={category.id} role="group">
                      <div id={`settings-outline-row-${category.id}`} className="flex items-center gap-0.5">
                        <button
                          id={`settings-tab-${category.id}`}
                          type="button"
                          role="treeitem"
                          aria-selected={isActiveTab}
                          aria-controls={`settings-panel-${category.id}`}
                          onClick={() => onOpen(category.id, category.id)}
                          className={cn(
                            "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
                            isActiveTab
                              ? "bg-sky-500/15 font-medium text-zinc-100 ring-1 ring-sky-500/30"
                              : "text-zinc-300 hover:bg-zinc-800/70 hover:text-zinc-100",
                          )}
                        >
                          <SettingsCategoryIcon
                            id={category.id}
                            size={14}
                            className={cn("shrink-0", isActiveTab ? "text-sky-400" : "text-zinc-500")}
                          />
                          <span id={`settings-tab-${category.id}-label`} className="min-w-0 flex-1 truncate">
                            {category.label}
                          </span>
                          {modCount > 0 ? (
                            <span
                              id={`settings-outline-changed-${category.id}`}
                              title={`${modCount} modified setting${modCount === 1 ? "" : "s"}`}
                              className="rounded-full bg-sky-500/15 px-1.5 py-0 text-[10px] font-medium text-sky-300 tabular-nums"
                            >
                              {modCount}
                            </span>
                          ) : null}
                          {isDirty ? (
                            <span
                              id={`settings-outline-dirty-${category.id}`}
                              className="size-1.5 shrink-0 rounded-full bg-amber-400"
                              title="Unsaved changes"
                            />
                          ) : null}
                        </button>

                        {hasSubSections ? (
                          <button
                            id={`settings-outline-toggle-${category.id}`}
                            type="button"
                            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${category.label}`}
                            aria-expanded={isExpanded}
                            onClick={() => onToggleExpand(category.id)}
                            className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                          >
                            <ChevronRight
                              id={`settings-outline-toggle-${category.id}-icon`}
                              size={13}
                              className={cn("transition-transform", isExpanded && "rotate-90")}
                            />
                          </button>
                        ) : null}
                      </div>

                      {isExpanded && hasSubSections ? (
                        <div className="mt-0.5 ml-3 flex flex-col gap-0.5 border-l border-zinc-800 pl-2">
                          {category.sections.map((section) => {
                            const selected = isActiveTab && activeSectionId === section.id;
                            const sectionChanged = changedIds.has(section.id);
                            return (
                              <button
                                id={`settings-outline-${section.id}`}
                                key={section.id}
                                type="button"
                                role="treeitem"
                                aria-selected={selected}
                                onClick={() => onOpen(category.id, section.id)}
                                className={cn(
                                  "flex h-6 w-full items-center gap-1.5 rounded px-2 text-left text-[11px] transition-colors",
                                  selected
                                    ? "bg-zinc-800/90 font-medium text-zinc-100"
                                    : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200",
                                )}
                              >
                                <span id={`settings-outline-${section.id}-label`} className="min-w-0 flex-1 truncate">
                                  {section.label}
                                </span>
                                {sectionChanged ? (
                                  <span
                                    id={`settings-outline-changed-${section.id}`}
                                    title="Changed from default"
                                    className="size-1.5 shrink-0 rounded-full bg-sky-400"
                                  />
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <div className="shrink-0 border-t border-zinc-800/80 p-2">
        <button
          id="settings-outline-shortcuts"
          type="button"
          onClick={onOpenShortcuts}
          className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-800/80 hover:text-zinc-100"
        >
          <Keyboard size={14} className="shrink-0 text-zinc-500" />
          <span className="truncate">Keyboard Shortcuts</span>
        </button>
      </div>
    </nav>
  );
});
