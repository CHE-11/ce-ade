import { ArrowRight, SearchX } from "lucide-react";
import { memo, useMemo, type ReactNode } from "react";
import { Button } from "../Button";
import type { DocSearchMatch } from "./docs-search";

type DocsSearchResultsProps = {
  query: string;
  matches: readonly DocSearchMatch[];
  onSelect: (docId: string, headingId: string | null) => void;
  onClearSearch: () => void;
};

function highlightMatch(text: string, tokens: readonly string[]): ReactNode {
  if (tokens.length === 0 || !text) return text;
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

export const DocsSearchResults = memo(function DocsSearchResults({ query, matches, onSelect, onClearSearch }: DocsSearchResultsProps) {
  const trimmed = query.trim();
  const tokens = useMemo(() => trimmed.toLowerCase().split(/\s+/).filter(Boolean), [trimmed]);

  const grouped = useMemo(() => {
    const map = new Map<string, { docTitle: string; items: DocSearchMatch[] }>();
    for (const item of matches) {
      let bucket = map.get(item.docId);
      if (!bucket) {
        bucket = { docTitle: item.docTitle, items: [] };
        map.set(item.docId, bucket);
      }
      bucket.items.push(item);
    }
    return [...map.entries()];
  }, [matches]);

  if (matches.length === 0) {
    return (
      <div id="docs-search-empty" className="flex flex-col items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950/50 px-6 py-12 text-center">
        <SearchX id="docs-search-empty-icon" size={26} className="text-zinc-600" />
        <h3 id="docs-search-empty-title" className="mt-3 text-sm font-medium text-zinc-200">
          No docs match "{trimmed}"
        </h3>
        <p id="docs-search-empty-hint" className="mt-1 max-w-md text-xs text-zinc-500">
          Try a different keyword such as agent, git, MCP, or settings.
        </p>
        <Button id="docs-search-reset-btn" size="sm" variant="outline" className="mt-4" onClick={onClearSearch}>
          Clear search
        </Button>
      </div>
    );
  }

  return (
    <div id="docs-search-results" className="flex flex-col gap-5">
      <div id="docs-search-results-header" className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
        <div id="docs-search-results-heading">
          <h2 id="docs-search-results-title" className="text-lg font-medium text-zinc-100">
            Search results for "{trimmed}"
          </h2>
          <p id="docs-search-results-count" className="mt-0.5 text-xs text-zinc-500">
            {matches.length} matching section{matches.length === 1 ? "" : "s"} across {grouped.length} page{grouped.length === 1 ? "" : "s"}
          </p>
        </div>
        <Button id="docs-search-done-btn" size="xs" variant="ghost" onClick={onClearSearch}>
          Back to docs
        </Button>
      </div>

      {grouped.map(([docId, group]) => (
        <section id={`docs-search-group-${docId}`} key={docId} className="flex flex-col gap-1.5">
          <div id={`docs-search-group-${docId}-header`} className="flex items-center gap-2 px-1">
            <h3 id={`docs-search-group-${docId}-title`} className="text-xs font-semibold tracking-wide text-zinc-300 uppercase">
              {group.docTitle}
            </h3>
            <span id={`docs-search-group-${docId}-count`} className="text-[11px] text-zinc-500">
              ({group.items.length})
            </span>
          </div>

          <div id={`docs-search-group-${docId}-list`} className="divide-y divide-zinc-800/80 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
            {group.items.map((item) => (
              <button
                id={`docs-search-result-${item.key.replace(":", "-")}`}
                key={item.key}
                type="button"
                onClick={() => onSelect(item.docId, item.headingId)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-zinc-900/90"
              >
                <div id={`docs-search-result-${item.key.replace(":", "-")}-body`} className="min-w-0 flex-1">
                  <span id={`docs-search-result-${item.key.replace(":", "-")}-label`} className="text-sm font-medium text-zinc-100">
                    {highlightMatch(item.label, tokens)}
                  </span>
                  {item.snippet ? (
                    <p id={`docs-search-result-${item.key.replace(":", "-")}-snippet`} className="mt-0.5 truncate text-xs text-zinc-500">
                      {highlightMatch(item.snippet, tokens)}
                    </p>
                  ) : (
                    <p id={`docs-search-result-${item.key.replace(":", "-")}-path`} className="mt-0.5 truncate text-xs text-zinc-500">
                      {item.docTitle}
                    </p>
                  )}
                </div>
                <ArrowRight id={`docs-search-result-${item.key.replace(":", "-")}-icon`} size={14} className="shrink-0 text-zinc-600" />
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
});
