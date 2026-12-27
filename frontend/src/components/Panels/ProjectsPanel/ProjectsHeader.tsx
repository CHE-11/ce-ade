import { Search, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { Project } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { fileName } from "../../../lib/paths";

export function projectMatchesQuery(project: Project, needle: string) {
  if (!needle) return true;
  const name = (project.name || fileName(project.path)).toLowerCase();
  return name.includes(needle);
}

export function HeaderButton({
  id,
  label,
  pressed,
  expanded,
  controls,
  onClick,
  children,
}: {
  id: string;
  label: string;
  pressed?: boolean;
  expanded?: boolean;
  controls?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onClick}
      className={cn("flex size-6 items-center justify-center rounded", pressed ? "bg-sky-500/20 text-sky-300" : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200")}
    >
      {children}
    </button>
  );
}

type SearchProps = { id: string; query: string; onQuery: (query: string) => void; onClose: () => void };

/** The project filter under the header. It takes focus when it opens. */
export function ProjectSearchField({ id, query, onQuery, onClose }: SearchProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  return (
    <div id={id} className="shrink-0 border-b border-zinc-800 px-1.5 py-1">
      <label id={`${id}-field`} className="flex h-6 items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-1.5 focus-within:border-sky-500">
        <Search id={`${id}-icon`} size={12} className="shrink-0 text-zinc-500" />
        <input
          id={`${id}-input`}
          ref={inputRef}
          type="text"
          value={query}
          autoComplete="off"
          spellCheck={false}
          placeholder="Filter projects"
          aria-label="Filter projects"
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (query) {
              onQuery("");
              return;
            }
            onClose();
          }}
          className="h-6 min-w-0 flex-1 bg-transparent text-[11px] text-zinc-200 outline-none select-text placeholder:text-zinc-600"
        />
        {query ? (
          <button
            id={`${id}-clear`}
            type="button"
            title="Clear search"
            aria-label="Clear search"
            onClick={() => {
              onQuery("");
              inputRef.current?.focus();
            }}
            className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X id={`${id}-clear-icon`} size={12} />
          </button>
        ) : null}
      </label>
    </div>
  );
}
