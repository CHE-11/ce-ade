import { ArrowRight, Filter, SearchX } from "lucide-react";
import { memo, useMemo, type ReactNode } from "react";
import { Button } from "../Button";
import { SettingsCategoryIcon } from "./SettingsOutline";
import type { SettingsSearchMatch, SettingsTabId } from "./settings-outline";

type SettingsSearchResultsProps = {
  query: string;
  modifiedOnly: boolean;
  matches: readonly SettingsSearchMatch[];
  onSelect: (categoryId: SettingsTabId, targetId: string) => void;
  onClearSearch: () => void;
};

function highlightMatch(text: string, tokens: readonly string[]): ReactNode {
  if (tokens.length === 0) return text;
  const escaped = tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(regex);
  if (parts.length <= 1) return text;
  return parts.map((part, index) => {
    const isHit = tokens.some((token) => part.toLowerCase() === token);
    return isHit ? (
      <mark key={index} className="rounded bg-sky-500/25 px-0.5 text-sky-200">
        {part}
      </mark>
    ) : (
      part
    );
  });
}

export const SettingsSearchResults = memo(function SettingsSearchResults({
  query,
  modifiedOnly,
  matches,
  onSelect,
  onClearSearch,
}: SettingsSearchResultsProps) {
  const trimmed = query.trim();
  const tokens = useMemo(() => trimmed.toLowerCase().split(/\s+/).filter(Boolean), [trimmed]);

  const grouped = useMemo(() => {
    const map = new Map<SettingsTabId, { categoryLabel: string; items: SettingsSearchMatch[] }>();
    for (const item of matches) {
      let bucket = map.get(item.categoryId);
      if (!bucket) {
        bucket = { categoryLabel: item.categoryLabel, items: [] };
        map.set(item.categoryId, bucket);
      }
      bucket.items.push(item);
    }
    return [...map.entries()];
  }, [matches]);

  if (matches.length === 0) {
    return (
      <div
        id="settings-search-empty"
        className="flex flex-col items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950/50 px-6 py-12 text-center"
      >
        {modifiedOnly && !trimmed ? (
          <Filter size={26} className="text-zinc-600" />
        ) : (
          <SearchX size={26} className="text-zinc-600" />
        )}
        <h3 className="mt-3 text-sm font-medium text-zinc-200">
          {modifiedOnly && !trimmed ? "No modified settings" : `No settings match "${trimmed}"`}
        </h3>
        <p className="mt-1 max-w-md text-xs text-zinc-500">
          {modifiedOnly && !trimmed
            ? "Everything currently uses its default configuration."
            : "Try a different keyword such as font, theme, model, git, or timeout."}
        </p>
        <Button id="settings-search-reset-btn" size="sm" variant="outline" className="mt-4" onClick={onClearSearch}>
          {modifiedOnly && !trimmed ? "Show all settings" : "Clear search"}
        </Button>
      </div>
    );
  }

  return (
    <div id="settings-search-results" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
        <div>
          <h2 className="text-lg font-medium text-zinc-100">
            {trimmed ? `Search results for "${trimmed}"` : "Modified settings"}
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            {matches.length} matching setting{matches.length === 1 ? "" : "s"} across {grouped.length} categor{grouped.length === 1 ? "y" : "ies"}
          </p>
        </div>
        <Button id="settings-search-done-btn" size="xs" variant="ghost" onClick={onClearSearch}>
          Back to categories
        </Button>
      </div>

      {grouped.map(([categoryId, group]) => (
        <section key={categoryId} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 px-1">
            <SettingsCategoryIcon id={categoryId} size={14} className="text-sky-400" />
            <h3 className="text-xs font-semibold tracking-wide text-zinc-300 uppercase">{group.categoryLabel}</h3>
            <span className="text-[11px] text-zinc-500">({group.items.length})</span>
          </div>

          <div className="divide-y divide-zinc-800/80 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
            {group.items.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelect(item.categoryId, item.targetId)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-zinc-900/90"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100">{highlightMatch(item.label, tokens)}</span>
                    {item.isChanged ? (
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                        Modified
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-zinc-500">
                    {item.categoryLabel} → {item.sectionLabel}
                  </p>
                </div>
                <ArrowRight size={14} className="shrink-0 text-zinc-600" />
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
});

