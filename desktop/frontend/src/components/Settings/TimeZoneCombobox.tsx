import { Check, ChevronDown, Clock, Search } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/cn";

const timeZones = ["UTC", ...Intl.supportedValuesOf("timeZone").filter(zone => zone !== "UTC")];
const normalize = (text: string) => text.toLowerCase().replace(/[_/\s]+/g, " ").trim();

type TimeZoneComboboxProps = {
  id: string;
  labelId: string;
  value: string;
  disabled: boolean;
  onChange: (zone: string) => void;
};

export function TimeZoneCombobox({ id, labelId, value, disabled, onChange }: TimeZoneComboboxProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<number | null>(null);
  const listId = `${id}-list`;
  const needle = normalize(query);
  const zones = timeZones.includes(value) ? timeZones : ["UTC", value, ...timeZones.slice(1)];
  const matches = needle ? zones.filter(zone => normalize(zone).includes(needle)) : zones;
  const active = highlight ?? (needle ? 0 : matches.indexOf(value));
  const activeId = matches[active] ? `${id}-option-${active}` : undefined;

  function placePanel() {
    const rect = trigger.current?.getBoundingClientRect();
    const element = panel.current;
    if (!rect || !element) return;
    const below = window.innerHeight - rect.bottom;
    const above = rect.top;
    const showAbove = below < 320 && above > below;
    element.style.right = `clamp(8px, ${window.innerWidth - rect.right}px, 100vw - min(19rem, 100vw - 16px) - 8px)`;
    element.style.top = showAbove ? "auto" : `${rect.bottom + 4}px`;
    element.style.bottom = showAbove ? `${window.innerHeight - rect.top + 4}px` : "auto";
    element.style.maxHeight = `${Math.min(320, Math.max(0, (showAbove ? above : below) - 12))}px`;
  }

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", placePanel);
    window.addEventListener("scroll", placePanel, true);
    return () => {
      window.removeEventListener("resize", placePanel);
      window.removeEventListener("scroll", placePanel, true);
    };
  }, [open]);

  useEffect(() => {
    if (open) activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [open, activeId, needle]);

  useEffect(() => {
    if (disabled) panel.current?.hidePopover();
  }, [disabled]);

  function choose(zone: string) {
    if (disabled) return;
    panel.current?.hidePopover();
    trigger.current?.focus();
    if (zone !== value) onChange(zone);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!matches.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight(Math.max(0, Math.min(matches.length - 1, active + step)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (matches[active]) choose(matches[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      panel.current?.hidePopover();
      trigger.current?.focus();
    }
  }

  return (
    <>
      <button
        id={id}
        ref={trigger}
        type="button"
        popoverTarget={`${id}-panel`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${id}-value`}
        disabled={disabled}
        className="flex h-8 w-64 max-w-full min-w-0 items-center gap-2 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-left text-zinc-100 outline-none hover:border-zinc-500 focus-visible:border-sky-500 aria-expanded:border-sky-500 disabled:opacity-50"
      >
        <Clock id={`${id}-clock`} size={14} className="shrink-0 text-zinc-400" aria-hidden="true" />
        <span id={`${id}-value`} className="flex-1 truncate">{value.replaceAll("_", " ")}</span>
        <ChevronDown id={`${id}-chevron`} size={14} className="shrink-0 text-zinc-400" aria-hidden="true" />
      </button>
      <div
        id={`${id}-panel`}
        ref={panel}
        popover="auto"
        role="dialog"
        aria-labelledby={labelId}
        onBeforeToggle={event => {
          if (event.newState !== "open") return;
          setQuery("");
          setHighlight(null);
          placePanel();
        }}
        onToggle={event => {
          const expanded = event.newState === "open";
          setOpen(expanded);
          if (expanded) search.current?.focus();
        }}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) {
            event.currentTarget.hidePopover();
          }
        }}
        className="fixed inset-auto m-0 w-[19rem] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950 text-xs text-zinc-100 shadow-xl open:flex"
      >
        <div id={`${id}-search-row`} className="relative shrink-0 border-b border-zinc-800 p-2">
          <Search id={`${id}-search-icon`} size={14} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
          <input
            id={`${id}-search`}
            ref={search}
            type="text"
            role="combobox"
            aria-label="Search time zones"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={open ? activeId : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Search time zones…"
            value={query}
            onChange={event => {
              setQuery(event.target.value);
              setHighlight(null);
            }}
            onKeyDown={handleKeyDown}
            className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 pr-2 pl-7 outline-none placeholder:text-zinc-500 focus:border-sky-500"
          />
        </div>
        <ul id={listId} role="listbox" aria-labelledby={labelId} className="min-h-0 overflow-y-auto overscroll-contain p-1">
          {open && matches.map((zone, index) => (
            <li
              id={`${id}-option-${index}`}
              key={zone}
              ref={index === active ? activeOption : undefined}
              role="option"
              aria-selected={zone === value}
              onMouseDown={event => event.preventDefault()}
              onClick={() => choose(zone)}
              className={cn("flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-zinc-800", index === active && "bg-zinc-800", zone === value && "text-sky-300")}
            >
              <span id={`${id}-option-${index}-name`} className="truncate">{zone.replaceAll("_", " ")}</span>
              {zone === value && <Check id={`${id}-selected`} size={14} className="shrink-0" aria-hidden="true" />}
            </li>
          ))}
        </ul>
        {matches.length === 0 && <p id={`${id}-empty`} role="status" className="px-3 py-2 text-zinc-400">No matching time zones.</p>}
      </div>
    </>
  );
}
