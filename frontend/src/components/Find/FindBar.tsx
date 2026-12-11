import { CaseSensitive, ChevronDown, ChevronUp, X } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";
import { cn } from "../../lib/cn";

type Props = {
  id: string;
  query: string;
  count: number;
  /** Active match, starting at 0. Negative when there is no active match. */
  index: number;
  caseSensitive: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onQuery: (value: string) => void;
  onCase: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
};

function countLabel(query: string, count: number, index: number) {
  if (!query) return "";
  if (count > 0 && index >= 0) return `${index + 1} of ${count}`;
  return "No results";
}

export function FindBar({ id, query, count, index, caseSensitive, inputRef, onQuery, onCase, onPrevious, onNext, onClose }: Props) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Enter" || event.key === "F3") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) onPrevious();
      else onNext();
    }
  };

  return (
    <div
      id={id}
      data-find-bar=""
      role="search"
      className="absolute top-1.5 right-2 z-30 flex h-7 items-center gap-0.5 rounded-md border border-zinc-700 bg-zinc-900 px-1 shadow-lg"
    >
      <input
        id={`${id}-input`}
        ref={inputRef}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Find"
        aria-label="Find"
        spellCheck={false}
        className="h-5 w-36 bg-transparent px-1 text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
      />
      <span id={`${id}-count`} className="min-w-14 px-1 text-right text-[10px] text-zinc-500 tabular-nums">
        {countLabel(query, count, index)}
      </span>
      <button
        id={`${id}-case`}
        type="button"
        aria-pressed={caseSensitive}
        title="Match case"
        aria-label="Match case"
        onClick={onCase}
        className={cn("flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100", caseSensitive && "bg-zinc-800 text-sky-300")}
      >
        <CaseSensitive id={`${id}-case-icon`} size={13} />
      </button>
      <button
        id={`${id}-previous`}
        type="button"
        title="Previous match (Shift+Enter)"
        aria-label="Previous match"
        onClick={onPrevious}
        className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      >
        <ChevronUp id={`${id}-previous-icon`} size={14} />
      </button>
      <button
        id={`${id}-next`}
        type="button"
        title="Next match (Enter)"
        aria-label="Next match"
        onClick={onNext}
        className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      >
        <ChevronDown id={`${id}-next-icon`} size={14} />
      </button>
      <button
        id={`${id}-close`}
        type="button"
        title="Close (Escape)"
        aria-label="Close find"
        onClick={onClose}
        className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      >
        <X id={`${id}-close-icon`} size={13} />
      </button>
    </div>
  );
}
