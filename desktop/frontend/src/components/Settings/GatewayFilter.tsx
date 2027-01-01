import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

const inputClass = "h-7 w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none focus-visible:border-sky-500";

export function GatewayFilter({ name, label, value, options, onChange }: {
  name: string;
  label: string;
  value: string[];
  options: Record<string, string>;
  onChange: (next: string[]) => void;
}) {
  const id = `gateway-filter-${name}`;
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  function place() {
    const rect = trigger.current?.getBoundingClientRect();
    const node = panel.current;
    if (!rect || !node) return;
    const below = window.innerHeight - rect.bottom;
    const above = below < 280 && rect.top > below;
    node.style.top = above ? "auto" : `${rect.bottom + 4}px`;
    node.style.bottom = above ? `${window.innerHeight - rect.top + 4}px` : "auto";
    node.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 232))}px`;
    node.style.maxHeight = `${Math.min(280, (above ? rect.top : below) - 12)}px`;
  }

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  const entries = Object.entries(options);
  const matches = entries.filter(([, title]) => title.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = value.map((key) => options[key] ?? key);
  const summary = selected.join(name === "group" ? " / " : ", ") || (name === "group" ? "No grouping" : "Any");

  return (
    <div id={`${id}-field`} className="min-w-0 text-xs">
      <label id={`${id}-label`} htmlFor={id} className="mb-1 block text-zinc-400">{label}</label>
      <button
        id={id}
        type="button"
        ref={trigger}
        aria-expanded={open}
        aria-controls={open ? `${id}-choices` : undefined}
        aria-label={`${label}, ${summary}`}
        title={summary}
        className={cn(inputClass, "flex items-center gap-1.5 text-left text-xs hover:border-zinc-500",
          value.length > 0 && "border-sky-800 bg-sky-950/40 text-sky-200")}
        popoverTarget={`${id}-choices`}
      >
        <span id={`${id}-value`} className="min-w-0 flex-1 truncate">{summary}</span>
        {value.length > 1 && <span id={`${id}-count`} className="rounded bg-sky-900 px-1.5">{value.length}</span>}
        <ChevronDown id={`${id}-icon`} className={cn("size-3.5 shrink-0", open && "rotate-180")} aria-hidden />
      </button>
      <div
        id={`${id}-choices`}
        popover="auto"
        ref={panel}
        role="group"
        aria-labelledby={`${id}-label`}
        className="fixed inset-auto m-0 w-56 max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 p-1 text-xs text-zinc-200 shadow-xl open:flex"
        onBeforeToggle={event => {
          if (event.newState === "open") {
            setSearch("");
            place();
          }
        }}
        onToggle={event => {
          setOpen(event.newState === "open");
          if (event.newState === "open") panel.current?.querySelector("input")?.focus();
        }}
        onBlur={event => {
          const target = event.relatedTarget;
          if (target && target !== trigger.current && !event.currentTarget.contains(target)) event.currentTarget.hidePopover();
        }}
        onKeyDown={event => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.hidePopover();
            trigger.current?.focus();
          }
        }}
      >
        {entries.length > 10 && (
          <input id={`${id}-search`} type="search" aria-label={`Search ${label}`} placeholder="Search…" className={cn(inputClass, "mb-1 shrink-0 text-xs")}
            value={search} onChange={(event) => setSearch(event.target.value)} />
        )}
        <div id={`${id}-items`} className="min-h-0 overflow-y-auto overscroll-contain">
          {matches.map(([key, title]) => {
            const checked = value.includes(key);
            const option = `${id}-option-${encodeURIComponent(key)}`;
            return (
              <label id={`${option}-label`} key={key} className="flex cursor-pointer items-center gap-2 rounded break-words px-2 py-1.5 text-zinc-200 hover:bg-zinc-800 focus-within:bg-zinc-800">
                <input id={option} type="checkbox" className="shrink-0 accent-sky-500" checked={checked}
                  onChange={() => onChange(checked ? value.filter((item) => item !== key) : [...value, key])} />
                {title}
              </label>
            );
          })}
          {!matches.length && <p id={`${id}-empty`} className="p-2 text-zinc-400">No matches</p>}
        </div>
        <button id={`${id}-clear`} type="button" className="border-t border-zinc-700 p-1.5 text-left text-sky-300 hover:bg-zinc-800"
          onClick={() => { onChange([]); setSearch(""); }}>Clear selection</button>

      </div>
    </div>
  );
}
