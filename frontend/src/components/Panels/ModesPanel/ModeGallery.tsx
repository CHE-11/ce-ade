import { EyeOff, PanelLeftClose, Plus, Search, X } from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import type { ModeDefinition } from "../../../../../types/git";
import { engineOf, isBuiltinModified, isSimpleMode, modeProviders } from "../../../lib/agent-modes";
import { cn } from "../../../lib/cn";
import { ModeGlyph, ProviderGlyph, executableStepCount } from "./mode-ui";

type Filter = "all" | "custom" | "pipeline";

type ModeGalleryProps = {
  sid: (id: string) => string;
  catalog: ModeDefinition[];
  selectedId: string;
  dirtySelected: boolean;
  providerLabel: (agent: string) => string;
  onSelect: (id: string) => void;
  onStartCreate: () => void;
  onCollapse?: () => void;
  width?: number;
  className?: string;
};

export const ModeGallery = memo(function ModeGallery({
  sid,
  catalog,
  selectedId,
  dirtySelected,
  providerLabel,
  onSelect,
  onStartCreate,
  onCollapse,
  width,
  className,
}: ModeGalleryProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const searchRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return catalog.filter((mode) => {
      if (filter === "custom" && mode.builtin) return false;
      if (filter === "pipeline" && engineOf(mode) === "turn") return false;
      if (!needle) return true;
      const providers = modeProviders(mode).map((agent) => `${agent} ${providerLabel(agent)}`).join(" ").toLowerCase();
      return (
        mode.label.toLowerCase().includes(needle)
        || mode.id.toLowerCase().includes(needle)
        || mode.hint.toLowerCase().includes(needle)
        || providers.includes(needle)
      );
    });
  }, [catalog, filter, query, providerLabel]);

  const customModes = useMemo(() => filtered.filter((mode) => !mode.builtin), [filtered]);
  const builtinModes = useMemo(() => filtered.filter((mode) => mode.builtin), [filtered]);

  const renderCard = (mode: ModeDefinition) => {
    const active = mode.id === selectedId;
    const providers = modeProviders(mode);
    const engine = engineOf(mode);
    const modified = isBuiltinModified(mode);
    const steps = executableStepCount(mode);
    const showUnsaved = active && dirtySelected;
    const readOnly = mode.permission === "read-project-strict";
    const bare = isSimpleMode(mode);

    return (
      <button
        id={sid(`modes-card-${mode.id}`)}
        key={mode.id}
        type="button"
        aria-current={active ? "true" : undefined}
        onClick={() => onSelect(mode.id)}
        className={cn(
          "group mb-1 w-full rounded-md border px-2.5 py-2 text-left motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-500",
          active
            ? "border-sky-500/60 bg-sky-950/50 text-zinc-100"
            : "border-transparent bg-transparent text-zinc-300 hover:border-zinc-800 hover:bg-zinc-900/80",
          mode.hidden && !active && "opacity-65",
        )}
      >
        <div id={sid(`modes-card-${mode.id}-head`)} className="flex items-center gap-1.5">
          <ModeGlyph id={sid(`modes-card-${mode.id}-icon`)} mode={mode} size={13} />
          <span id={sid(`modes-card-${mode.id}-label`)} className="min-w-0 flex-1 truncate font-medium text-zinc-100">
            {mode.label}
          </span>
          {showUnsaved ? (
            <span
              id={sid(`modes-card-${mode.id}-unsaved`)}
              title="Unsaved changes"
              aria-label="Unsaved changes"
              className="size-1.5 shrink-0 rounded-full bg-amber-400"
            />
          ) : modified ? (
            <span
              id={sid(`modes-card-${mode.id}-modified`)}
              title="Modified built-in mode"
              className="rounded bg-zinc-800 px-1 py-0.5 text-[9px] font-medium text-zinc-400"
            >
              Edited
            </span>
          ) : null}
          {mode.hidden ? (
            <EyeOff id={sid(`modes-card-${mode.id}-hidden`)} size={11} className="shrink-0 text-zinc-500" aria-label="Hidden from picker" />
          ) : null}
        </div>
        <p id={sid(`modes-card-${mode.id}-hint`)} className="mt-1 line-clamp-2 text-[11px] leading-4 text-zinc-500">
          {mode.hint || "No description"}
        </p>
        <div id={sid(`modes-card-${mode.id}-footer`)} className="mt-1.5 flex items-center gap-1.5 text-[10px] text-zinc-500">
          <span id={sid(`modes-card-${mode.id}-steps`)} className="truncate">
            {engine === "turn" ? "1 turn" : `${steps} steps`}
          </span>
          {readOnly ? (
            <span id={sid(`modes-card-${mode.id}-ro`)} className="rounded bg-zinc-900 px-1 py-0.5 text-[9px] text-zinc-400">
              Read-only
            </span>
          ) : bare ? (
            <span id={sid(`modes-card-${mode.id}-bare`)} className="rounded bg-zinc-900 px-1 py-0.5 text-[9px] text-zinc-400">
              Bare
            </span>
          ) : null}
          {providers.length > 0 ? (
            <span id={sid(`modes-card-${mode.id}-providers`)} className="ml-auto flex shrink-0 items-center gap-0.5">
              {providers.slice(0, 4).map((agent) => (
                <span
                  id={sid(`modes-card-${mode.id}-provider-${agent}`)}
                  key={agent}
                  title={providerLabel(agent)}
                  className="inline-flex size-4 items-center justify-center rounded border border-zinc-800 bg-zinc-950"
                >
                  <ProviderGlyph id={sid(`modes-card-${mode.id}-provider-${agent}-glyph`)} agent={agent} label={providerLabel(agent)} size="xs" />
                </span>
              ))}
              {providers.length > 4 ? (
                <span id={sid(`modes-card-${mode.id}-provider-more`)} className="text-[9px] text-zinc-500">+{providers.length - 4}</span>
              ) : null}
            </span>
          ) : null}
        </div>
      </button>
    );
  };

  return (
    <aside
      id={sid("modes-gallery")}
      style={width ? { width: `${width}px` } : undefined}
      className={cn("flex min-h-0 shrink-0 flex-col bg-chrome", className)}
    >
      <div id={sid("modes-gallery-head")} className="flex h-10 shrink-0 items-center gap-1.5 border-b border-zinc-800 px-3">
        <h2 id={sid("modes-gallery-title")} className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
          Modes
        </h2>
        <span id={sid("modes-gallery-count")} className="rounded-full bg-zinc-900 px-1.5 py-0.5 text-[10px] tabular-nums text-zinc-400">
          {catalog.length}
        </span>
        <button
          id={sid("modes-create")}
          type="button"
          onClick={onStartCreate}
          title="Create a custom mode"
          aria-label="Create a custom mode"
          className="inline-flex h-6 items-center gap-1 rounded bg-sky-500/15 px-2 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25 focus-visible:outline-2 focus-visible:outline-sky-500"
        >
          <Plus id={sid("modes-create-icon")} size={12} />
          <span id={sid("modes-create-label")}>New</span>
        </button>
        {onCollapse ? (
          <button
            id={sid("modes-gallery-collapse")}
            type="button"
            onClick={onCollapse}
            title="Hide modes sidebar"
            aria-label="Hide modes sidebar"
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-sky-500"
          >
            <PanelLeftClose id={sid("modes-gallery-collapse-icon")} size={13} />
          </button>
        ) : null}
      </div>

      <div id={sid("modes-gallery-controls")} className="space-y-2 border-b border-zinc-800 px-2.5 py-2">
        <label
          id={sid("modes-gallery-search-wrap")}
          className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/70 px-2 py-1 focus-within:border-sky-500"
        >
          <Search id={sid("modes-gallery-search-icon")} size={12} className="shrink-0 text-zinc-500" />
          <input
            id={sid("modes-gallery-search")}
            ref={searchRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter modes or agents…"
            aria-label="Filter modes or agents"
            className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none placeholder:text-zinc-500"
          />
          {query ? (
            <button
              id={sid("modes-gallery-search-clear")}
              type="button"
              aria-label="Clear filter"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
              className="text-zinc-500 hover:text-zinc-200"
            >
              <X id={sid("modes-gallery-search-clear-icon")} size={12} />
            </button>
          ) : null}
        </label>
        <div id={sid("modes-gallery-filters")} className="flex items-center gap-1">
          {([
            ["all", "All"],
            ["custom", "Custom"],
            ["pipeline", "Multi-step"],
          ] as const).map(([key, label]) => (
            <button
              id={sid(`modes-gallery-filter-${key}`)}
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={cn(
                "rounded px-2 py-0.5 text-[11px] font-medium motion-safe:transition-colors",
                filter === key
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div id={sid("modes-gallery-list")} className="min-h-0 flex-1 overflow-y-auto p-2">
        {customModes.length > 0 ? (
          <div id={sid("modes-gallery-group-custom")} className="mb-3">
            <div id={sid("modes-gallery-group-custom-title")} className="mb-1 px-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
              Custom ({customModes.length})
            </div>
            {customModes.map(renderCard)}
          </div>
        ) : null}

        {builtinModes.length > 0 ? (
          <div id={sid("modes-gallery-group-builtin")}>
            <div id={sid("modes-gallery-group-builtin-title")} className="mb-1 px-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
              Built-in ({builtinModes.length})
            </div>
            {builtinModes.map(renderCard)}
          </div>
        ) : null}

        {filtered.length === 0 ? (
          <div id={sid("modes-gallery-empty")} className="px-2 py-6 text-center text-[11px] text-zinc-500">
            <p id={sid("modes-gallery-empty-text")}>No modes match this filter.</p>
            <button
              id={sid("modes-gallery-empty-reset")}
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
              className="mt-2 rounded border border-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-900"
            >
              Clear filters
            </button>
          </div>
        ) : null}
      </div>
    </aside>
  );
});
