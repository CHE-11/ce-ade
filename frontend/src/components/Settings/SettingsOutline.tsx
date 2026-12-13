import { ChevronRight, ChevronsDownUp, ChevronsUpDown, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "../../lib/cn";
import { SETTINGS_CATEGORIES, type SettingsTabId } from "./settings-outline";

type SettingsOutlineProps = {
  filtering: boolean;
  visibleCategoryIds: ReadonlySet<string>;
  hiddenIds: ReadonlySet<string>;
  activeId: string;
  collapsed: ReadonlySet<string>;
  dirty: ReadonlySet<string>;
  changed: ReadonlySet<string>;
  open: boolean;
  onToggleOpen: () => void;
  onToggle: (categoryId: string) => void;
  onCollapseAll: (categoryIds: string[], collapse: boolean) => void;
  onOpen: (categoryId: SettingsTabId, targetId: string) => void;
};

export function SettingsOutline({ filtering, visibleCategoryIds, hiddenIds, activeId, collapsed, dirty, changed, open, onToggleOpen, onToggle, onCollapseAll, onOpen }: SettingsOutlineProps) {
  const categories = SETTINGS_CATEGORIES.filter((category) => !filtering || visibleCategoryIds.has(category.id));
  const allCollapsed = categories.length > 0 && categories.every((category) => collapsed.has(category.id));
  if (!open) {
    return (
      <nav id="settings-outline" aria-label="Settings outline" className="flex w-9 shrink-0 flex-col items-center border-r border-zinc-800 bg-zinc-950/50 py-2">
        <button
          id="settings-outline-expand"
          type="button"
          title="Show outline"
          aria-label="Show outline"
          aria-expanded={false}
          aria-controls="settings-outline-tree"
          onClick={onToggleOpen}
          className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <PanelLeftOpen id="settings-outline-expand-icon" size={14} />
        </button>
      </nav>
    );
  }
  return (
    <nav id="settings-outline" aria-label="Settings outline" className="flex w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950/50 py-2 pl-2">
      <div id="settings-outline-header" className="flex h-7 shrink-0 items-center gap-1 pr-2">
        <span id="settings-outline-title" className="min-w-0 flex-1 truncate pl-1 text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
          Settings
        </span>
        <button
          id="settings-outline-collapse-all"
          type="button"
          title={filtering ? "Clear search to collapse the list" : allCollapsed ? "Expand all" : "Collapse all"}
          aria-label={allCollapsed ? "Expand all" : "Collapse all"}
          disabled={filtering || categories.length === 0}
          onClick={() => onCollapseAll(categories.map((category) => category.id), !allCollapsed)}
          className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
        >
          {allCollapsed ? <ChevronsUpDown id="settings-outline-collapse-all-icon" size={14} /> : <ChevronsDownUp id="settings-outline-collapse-all-icon" size={14} />}
        </button>
        <button
          id="settings-outline-collapse"
          type="button"
          title="Hide outline"
          aria-label="Hide outline"
          aria-expanded={true}
          aria-controls="settings-outline-tree"
          onClick={onToggleOpen}
          className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <PanelLeftClose id="settings-outline-collapse-icon" size={14} />
        </button>
      </div>
      <div id="settings-outline-scroll" className="settings-editor-body min-h-0 flex-1 overflow-y-auto">
      {categories.length === 0 ? (
        <p id="settings-outline-empty" className="px-3 py-2 text-[12px] text-zinc-500">
          No matching settings.
        </p>
      ) : (
        <div id="settings-outline-tree" role="tree" aria-label="Settings" className="pr-2">
          {categories.map((category) => {
            const open = filtering || !collapsed.has(category.id);
            const children = category.sections.flatMap((section) => {
              if (hiddenIds.has(section.id)) return [];
              const rows: { id: string; label: string; depth: 1 | 2 }[] = [{ id: section.id, label: section.label, depth: 1 }];
              for (const control of section.controls ?? []) {
                if (!control.outline || hiddenIds.has(control.id)) continue;
                rows.push({ id: control.id, label: control.label, depth: 2 });
              }
              return rows;
            });
            const categoryActive = activeId === category.id;
            const categoryChanged = category.sections.some((section) => changed.has(section.id));
            return (
              <div id={`settings-outline-group-${category.id}`} key={category.id} role="group">
                <div id={`settings-outline-row-${category.id}`} className="flex items-center">
                  <button
                    id={`settings-outline-toggle-${category.id}`}
                    type="button"
                    aria-label={`${open ? "Collapse" : "Expand"} ${category.label}`}
                    aria-expanded={open}
                    onClick={() => onToggle(category.id)}
                    className="flex size-6 shrink-0 items-center justify-center text-zinc-500 hover:text-zinc-200"
                  >
                    <ChevronRight id={`settings-outline-toggle-${category.id}-icon`} size={14} className={cn("transition-transform", open && "rotate-90")} />
                  </button>
                  <button
                    id={`settings-tab-${category.id}`}
                    type="button"
                    role="treeitem"
                    aria-selected={categoryActive}
                    aria-controls={`settings-panel-${category.id}`}
                    onClick={() => onOpen(category.id, category.id)}
                    className={cn(
                      "flex h-6 min-w-0 flex-1 items-center gap-2 border-l-2 pl-2 text-left text-[11px] font-semibold",
                      categoryActive ? "border-sky-500 bg-zinc-800/80 text-zinc-100" : "border-transparent text-zinc-300 hover:bg-zinc-800/60",
                    )}
                  >
                    <span id={`settings-tab-${category.id}-label`} className="min-w-0 flex-1 truncate">
                      {category.label}
                    </span>
                    {categoryChanged ? <span id={`settings-outline-changed-${category.id}`} title="Changed from the default" className="size-1.5 shrink-0 rounded-full bg-sky-400" /> : null}
                    {dirty.has(category.id) ? <span id={`settings-outline-dirty-${category.id}`} className="size-1.5 shrink-0 rounded-full bg-sky-400" title="Unsaved changes" /> : null}
                  </button>
                </div>
                {open
                  ? children.map((child) => {
                      const selected = activeId === child.id;
                      return (
                        <button
                          id={`settings-outline-${child.id}`}
                          key={child.id}
                          type="button"
                          role="treeitem"
                          aria-selected={selected}
                          onClick={() => onOpen(category.id, child.id)}
                          className={cn(
                            "flex h-6 w-full items-center gap-2 border-l-2 text-left text-[11px]",
                            child.depth === 2 ? "pl-12" : "pl-10",
                            selected ? "border-sky-500 bg-zinc-800/80 text-zinc-100" : "border-transparent text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200",
                          )}
                        >
                          <span id={`settings-outline-${child.id}-label`} className="min-w-0 flex-1 truncate">
                            {child.label}
                          </span>
                          {changed.has(child.id) ? <span id={`settings-outline-changed-${child.id}`} title="Changed from the default" className="size-1.5 shrink-0 rounded-full bg-sky-400" /> : null}
                        </button>
                      );
                    })
                  : null}
              </div>
            );
          })}
        </div>
      )}
      </div>
    </nav>
  );
}
