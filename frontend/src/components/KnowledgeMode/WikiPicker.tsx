import { useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { wikiMatches, wikiQuery, type WikiQuery } from "@/lib/knowledge-completion";
import { VaultFiles } from "./VaultFiles";

// A textarea has no DOM range for its caret. Mirror wrapping at its actual width.
function caretPoint(field: HTMLTextAreaElement) {
  const style = getComputedStyle(field);
  const rect = field.getBoundingClientRect();
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed", visibility: "hidden", top: "0", left: "0", width: field.clientWidth + "px",
    font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, padding: style.padding,
    whiteSpace: "pre-wrap", overflowWrap: "break-word", tabSize: style.tabSize,
  });
  mirror.textContent = field.value.slice(0, field.selectionStart);
  const mark = document.createElement("span");
  mark.textContent = field.value.slice(field.selectionStart) || "\u200b";
  mirror.appendChild(mark);
  document.body.appendChild(mirror);
  const x = rect.left + mark.offsetLeft - field.scrollLeft;
  const y = rect.top + mark.offsetTop - field.scrollTop;
  mirror.remove();
  return { x, y, height: parseFloat(style.lineHeight) || 24 };
}

export function useWikiPicker(id: string, input: RefObject<HTMLTextAreaElement | null>, value: string, replace: (value: string, caret: number) => void) {
  const { matches } = useContext(VaultFiles);
  const [request, setRequest] = useState<WikiQuery | null>(null);
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const rows = request ? wikiMatches(matches, request.query) : [];
  const selected = Math.min(index, rows.length - 1);
  const listId = id + "-wiki-picker";

  function update(field: HTMLTextAreaElement) {
    const query = field.selectionStart === field.selectionEnd ? wikiQuery(field.value, field.selectionStart) : null;
    setRequest(query && query.headingOf == null ? query : null);
    setIndex(0);
  }

  function choose(i: number) {
    if (!request || !rows[i]) return;
    const before = value.slice(0, request.start) + rows[i].target + request.suffix;
    replace(before + value.slice(request.end), before.length);
    setRequest(null);
  }

  useLayoutEffect(() => {
    const field = input.current;
    const panel = list.current;
    if (!field || !panel || !request) return;
    function position() {
      const { x, y, height } = caretPoint(field!);
      const box = panel!.getBoundingClientRect();
      panel!.style.left = Math.max(8, Math.min(x, window.innerWidth - box.width - 8)) + "px";
      panel!.style.top = Math.max(8, y + height + box.height + 8 <= window.innerHeight ? y + height + 3 : y - box.height - 3) + "px";
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [input, request, rows.length]);

  useLayoutEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected, request]);

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!request) return false;
    if (event.key === "Escape") setRequest(null);
    else if (rows.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (rows.length && !event.shiftKey && (event.key === "Enter" || event.key === "Tab")) choose(selected);
    else {
      if (event.key.startsWith("Arrow") || ["Home", "End", "Enter", "Tab"].includes(event.key)) setRequest(null);
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  const dismiss = () => setRequest(null);
  return {
    update, keyDown, dismiss,
    attributes: {
      "aria-autocomplete": "list" as const,
      "aria-controls": request ? listId : undefined,
      "aria-activedescendant": selected >= 0 ? listId + "-" + selected : undefined,
      onBlur: dismiss, onPointerDown: dismiss,
    },
    popup: request && createPortal(
      <div
        id={listId}
        ref={list}
        role="listbox"
        aria-label="Link a vault file"
        className="fixed z-50 max-h-[min(15rem,45vh)] w-80 max-w-[calc(100vw-1rem)] overflow-auto rounded-md border border-zinc-700 bg-zinc-900 p-1 shadow-xl"
        onMouseDown={event => event.preventDefault()}
        onClick={event => event.stopPropagation()}
      >
        {rows.map((row, i) => (
          <button
            id={listId + "-" + i}
            key={row.path}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={i === selected}
            title={row.path}
            className={cn("flex w-full flex-col rounded px-2 py-1 text-left", i === selected ? "bg-sky-500/15" : "hover:bg-zinc-800")}
            onClick={() => choose(i)}
          >
            <span id={listId + "-name-" + i} className="w-full truncate text-sm text-zinc-100">{row.label}</span>
            <span id={listId + "-path-" + i} className="w-full truncate text-xs text-zinc-400">{row.path}</span>
          </button>
        ))}
        {!rows.length && <p id={listId + "-empty"} role="status" className="px-2 py-1 text-xs text-zinc-400">No matching files</p>}
      </div>, document.body),
  };
}
