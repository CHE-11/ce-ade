import { useRef, useState, type ReactNode } from "react";
import { CaseSensitive, Ellipsis, Regex, WholeWord, X } from "lucide-react";
import type { SearchOptions } from "../../../../types/workbench";
import { cn } from "@/lib/cn";
import type { MatchRange } from "@/lib/knowledge-search";

export function highlightedText(id: string, text: string, ranges: MatchRange[], compact = false) {
  if (!ranges.length) return text;
  // Keep the same short lead as compact project search results.
  let cursor = compact ? Math.max(0, ranges[0][0] - 16) : 0;
  if (cursor && /[\uDC00-\uDFFF]/.test(text[cursor])) cursor--;
  const parts: ReactNode[] = cursor ? ["…"] : [];
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(
      <mark id={id + "-match-" + start} key={start} className="rounded-sm bg-amber-400/35 text-zinc-100">
        {text.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return parts;
}

type Props = {
  query: string;
  options: SearchOptions;
  status: string;
  onQuery: (query: string) => void;
  onOptions: (options: SearchOptions) => void;
  onEnter: () => void;
};

const toggles = [
  ["caseSensitive", "Match case", CaseSensitive],
  ["wholeWord", "Match whole word", WholeWord],
  ["regex", "Use regular expression", Regex],
] as const;

const button = "flex size-5 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline focus-visible:outline-sky-400";
const active = "bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 hover:text-sky-200";

export function KnowledgeSearchFields({ query, options, status, onQuery, onOptions, onEnter }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const filtered = Boolean(options.include.trim() || options.exclude.trim());
  return (
    <div id="knowledge-search-fields" className="flex shrink-0 flex-col gap-1 px-2 pt-2 pb-1">
      <div id="knowledge-search-box" className="flex items-center gap-0.5 rounded border border-zinc-700 bg-zinc-950 pr-0.5 focus-within:border-sky-500">
        <input
          id="knowledge-search-input"
          data-find-input=""
          ref={input}
          aria-label="Search notes"
          title={options.regex ? "Regular expression" : "Search notes with tag:, path:, file: or line:"}
          placeholder={options.regex ? "Regular expression" : "Search notes, tag: path: file:"}
          value={query}
          spellCheck={false}
          className="h-6 min-w-0 flex-1 bg-transparent px-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-500"
          onChange={event => onQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) onEnter();
          }}
        />
        {query && (
          <button
            id="knowledge-search-clear"
            type="button"
            title="Clear search"
            aria-label="Clear search"
            className={button}
            onClick={() => { onQuery(""); input.current?.focus(); }}
          >
            <X id="knowledge-search-clear-icon" size={12} />
          </button>
        )}
        {toggles.map(([key, label, Icon]) => (
          <button
            id={"knowledge-search-" + key}
            key={key}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={options[key]}
            className={cn(button, options[key] && active)}
            onMouseDown={event => event.preventDefault()}
            onClick={() => onOptions({ ...options, [key]: !options[key] })}
          >
            <Icon id={"knowledge-search-" + key + "-icon"} size={13} />
          </button>
        ))}
      </div>
      <div id="knowledge-search-scope" className="flex items-center gap-1 pl-1">
        <span id="knowledge-search-status" role="status" className="min-w-0 flex-1 truncate text-[11px] text-zinc-400">
          {status}{filtered && !expanded && " · Filtered"}
        </span>
        <button
          id="knowledge-search-toggle-details"
          type="button"
          title="Files to include and exclude"
          aria-label="Toggle include and exclude"
          aria-expanded={expanded}
          className={cn(button, (expanded || filtered) && active)}
          onClick={() => setExpanded(value => !value)}
        >
          <Ellipsis id="knowledge-search-toggle-details-icon" size={14} />
        </button>
      </div>
      {expanded && (["include", "exclude"] as const).map(key => (
        <label id={"knowledge-search-" + key + "-label"} key={key} className="flex flex-col gap-1 text-[11px] text-zinc-400">
          Files to {key}
          <input
            id={"knowledge-search-" + key}
            value={options[key]}
            spellCheck={false}
            placeholder={key === "include" ? "Projects/**/*.md, *.mdx" : "Archive, **/draft*.md"}
            className="h-6 min-w-0 rounded border border-zinc-700 bg-zinc-950 px-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-sky-500"
            onChange={event => onOptions({ ...options, [key]: event.target.value })}
          />
        </label>
      ))}
    </div>
  );
}
