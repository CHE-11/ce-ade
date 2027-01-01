import { ArrowDownUp, CalendarArrowDown, CalendarArrowUp, Check, ChevronDown, History, Timer, TrendingDown, TrendingUp } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { ModelSort } from "@/lib/agent-models";
import { cn } from "@/lib/cn";

const sortOptions = [
  { value: "default", label: "Default order", icon: ArrowDownUp },
  { value: "price-asc", label: "Lowest price", icon: TrendingUp },
  { value: "price-desc", label: "Highest price", icon: TrendingDown },
  { value: "updated-desc", label: "Recently updated", icon: Timer },
  { value: "updated-asc", label: "Least recently updated", icon: History },
  { value: "release-desc", label: "Newest releases", icon: CalendarArrowDown },
  { value: "release-asc", label: "Oldest releases", icon: CalendarArrowUp },
] as const satisfies readonly { value: ModelSort; label: string; icon: typeof ArrowDownUp }[];

type Props = {
  id: string;
  value: ModelSort;
  onChange: (sort: ModelSort) => void;
};

export function ModelSortSelect({ id, value, onChange }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const [highlight, setHighlight] = useState(0);
  const selectedIndex = Math.max(0, sortOptions.findIndex((option) => option.value === value));
  const selected = sortOptions[selectedIndex];
  const isOpen = menuStyle !== null;
  const activeId = `${id}-${sortOptions[highlight].value}`;

  const place = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 168), window.innerWidth - 16);
    const above = rect.top - 8;
    const below = window.innerHeight - rect.bottom - 8;
    const flip = below < 208 && above > below;
    setMenuStyle({
      width,
      left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      maxHeight: Math.max(0, (flip ? above : below) - 4),
      ...(flip ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !trigger.current?.contains(target) && !menu.current?.contains(target)) {
        setMenuStyle(null);
      }
    };
    window.addEventListener("pointerdown", dismissOutside);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("pointerdown", dismissOutside);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [isOpen]);

  useEffect(() => {
    const list = menu.current;
    const option = document.getElementById(activeId);
    if (!isOpen || !list || !option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [isOpen, activeId]);

  const open = () => {
    trigger.current?.focus({ preventScroll: true });
    setHighlight(selectedIndex);
    place();
  };

  const choose = (next: ModelSort) => {
    setMenuStyle(null);
    onChange(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const last = sortOptions.length - 1;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        if (!isOpen) open();
        else setHighlight((index) => Math.max(0, Math.min(last, index + (event.key === "ArrowDown" ? 1 : -1))));
        break;
      case "Home":
      case "End":
        if (!isOpen) break;
        event.preventDefault();
        setHighlight(event.key === "Home" ? 0 : last);
        break;
      case "Enter":
      case " ":
        if (!isOpen) break;
        event.preventDefault();
        choose(sortOptions[highlight].value);
        break;
      case "Escape":
        if (!isOpen) break;
        event.preventDefault();
        event.stopPropagation();
        setMenuStyle(null);
        break;
    }
  };

  return (
    <div className="ml-auto min-w-0">
      <span id={`${id}-label`} className="sr-only">Sort by</span>
      <button
        id={id}
        ref={trigger}
        type="button"
        role="combobox"
        title="Sort by"
        aria-labelledby={`${id}-label ${id}-value`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? `${id}-menu` : undefined}
        aria-activedescendant={isOpen ? activeId : undefined}
        onBlur={() => setMenuStyle(null)}
        onClick={() => isOpen ? setMenuStyle(null) : open()}
        onKeyDown={handleKeyDown}
        className={cn("flex h-6 max-w-full cursor-pointer items-center gap-2 rounded-md border px-2 text-left text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500", isOpen ? "border-zinc-700 bg-zinc-800" : "border-zinc-800 bg-zinc-900/60")}
      >
        <ArrowDownUp aria-hidden="true" size={12} className="shrink-0 text-zinc-400" />
        <span id={`${id}-value`} className="min-w-0 flex-1 truncate">{selected.label}</span>
        <ChevronDown aria-hidden="true" size={12} className={cn("shrink-0 text-zinc-400", isOpen && "rotate-180")} />
      </button>
      {menuStyle && createPortal(
        <ul
          id={`${id}-menu`}
          ref={menu}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={`${id}-label`}
          style={menuStyle}
          className="fixed z-50 overflow-auto rounded-md border border-zinc-700 bg-zinc-950 p-1 shadow-xl"
        >
          {sortOptions.map(({ value: option, label, icon: Icon }, index) => (
            <li
              key={option}
              id={`${id}-${option}`}
              role="option"
              aria-selected={option === value}
              onMouseEnter={() => setHighlight(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option)}
              className={cn("flex min-h-7 cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-[11px] text-zinc-200", index === highlight && "bg-zinc-800 outline outline-1 -outline-offset-1 outline-transparent forced-colors:outline-[Highlight]")}
            >
              <Icon aria-hidden="true" size={13} className="shrink-0 text-zinc-400" />
              <span className="min-w-0 flex-1">{label}</span>
              {option === value && <Check aria-hidden="true" size={13} className="shrink-0 text-sky-400" />}
            </li>
          ))}
        </ul>,
        trigger.current?.closest("[popover], dialog[open]") ?? document.body,
      )}
    </div>
  );
}
