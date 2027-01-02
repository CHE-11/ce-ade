import { Check, ChevronDown, Search } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { readOptions, filterChoices, menuPosition, navigate, selectedChoice, typeAhead, type Choice } from "@/lib/combobox";

type Props<T extends string | number> = {
  id?: string;
  name?: string;
  value?: T;
  onValueChange?: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
  searchable?: boolean;
  searchLabel?: string;
  placeholder?: string;
  placeholderIcon?: ReactNode;
  title?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
  size?: "compact" | "default";
  iconFor?: (value: string) => ReactNode;
  renderValue?: (value: string, label: string) => ReactNode;
  renderOption?: (value: string, label: string, id: string) => ReactNode;
};

export function Combobox<T extends string | number>({
  id, value, name, children, className, disabled, title, placeholder = "Select…", size = "compact",
  searchable, searchLabel = "Search options", placeholderIcon, onValueChange, onOpenChange, iconFor, renderValue, renderOption, ...labels
}: Props<T>) {
  const uid = useId();
  const base = id ?? "choice-" + uid;
  const listId = base + "-list";
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const buffer = useRef({ text: "", time: 0 });
  const [local, setLocal] = useState<string>();
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string>();
  const options = readOptions(children, base + "-option");
  const selected = selectedChoice(options, value ?? local) ?? (value === undefined ? selectedChoice(options, undefined) : undefined);
  const search = searchable ?? options.length >= 10;
  const shown = filterChoices(options, search ? query : "");
  const active = shown.find(row => !row.disabled && row.value === highlight) ?? shown.find(row => !row.disabled);
  const expanded = open && !disabled;

  function close() {
    onOpenChange?.(false);
    setOpen(false);
    setClosing(!!menu.current && !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    buffer.current.text = "";
  }

  function show() {
    onOpenChange?.(true);
    setClosing(false);
    setQuery("");
    setOpen(true);
    setHighlight(selected?.value);
  }

  useLayoutEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => setClosing(false), 120);
    return () => window.clearTimeout(timer);
  }, [closing]);

  function choose(row: Choice) {
    if (row.disabled) return;
    close();
    trigger.current?.focus({ preventScroll: true });
    if (selected?.value === row.value) return;
    if (value === undefined) setLocal(row.value);
    onValueChange?.(row.value);
  }

  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current;
    const popup = menu.current;
    if (!button || !popup) { close(); return; }
    const place = () => {
      const rect = button.getBoundingClientRect();
      if (!button.checkVisibility({ visibilityProperty: true }) || button.closest("[inert], [aria-hidden=true]") ||
          rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) {
        close();
        return;
      }
      const pos = menuPosition(rect, window.innerWidth, window.innerHeight, options.length, search);
      const style = popup.style;
      style.maxHeight = pos.maxHeight + "px";
      style.minWidth = pos.minWidth + "px";
      style.maxWidth = pos.maxWidth + "px";
      style.top = pos.top == null ? "" : pos.top + "px";
      style.bottom = pos.bottom == null ? "" : pos.bottom + "px";
      style.left = Math.max(8, Math.min(pos.left, window.innerWidth - popup.offsetWidth - 8)) + "px";
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !popup.contains(event.target) && !button.contains(event.target)) close();
    };
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node && popup.contains(event.target))) place();
    };
    place();
    (input.current ?? button).focus({ preventScroll: true });
    const resize = new ResizeObserver(place);
    const hidden = new MutationObserver(place);
    // A toolbar can wrap without changing the size of the trigger or its immediate wrapper.
    for (let node: HTMLElement | null = button; node; node = node.parentElement) {
      resize.observe(node);
      hidden.observe(node, { attributes: true, attributeFilter: ["hidden", "inert", "aria-hidden", "class", "style"] });
    }
    resize.observe(popup);
    const visibility = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) close(); });
    visibility.observe(button);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    return () => {
      resize.disconnect();
      hidden.disconnect();
      visibility.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [open, disabled, search, options.length]);

  useLayoutEffect(() => {
    if (expanded && active) document.getElementById(active.id)?.scrollIntoView({ block: "nearest" });
  }, [expanded, active?.id, query]);

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    const { key } = event;
    const editing = event.target === input.current;
    if (expanded && key === "Tab") {
      trigger.current?.focus({ preventScroll: true });
      close();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (expanded && key === "Escape") {
      close();
      trigger.current?.focus({ preventScroll: true });
    } else if (key === "Enter" || (key === " " && !editing)) {
      if (!expanded) show();
      else if (active) choose(active);
    } else if (key === "ArrowDown" || key === "ArrowUp" || (!editing && (key === "Home" || key === "End"))) {
      if (!expanded) show();
      if (expanded || key === "Home" || key === "End") setHighlight(navigate(shown, active?.value, key)?.value);
    } else if (!editing && key.length === 1) {
      if (!expanded) show();
      if (search) setQuery(key);
      else {
        const now = performance.now();
        const prefix = (now - buffer.current.time < 650 ? buffer.current.text : "") + key;
        const match = typeAhead(options, active?.value, prefix);
        buffer.current = { text: match ? prefix : key, time: now };
        const next = match ?? typeAhead(options, active?.value, key);
        if (next) setHighlight(next.value);
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const groups: { group?: Choice["group"]; rows: Choice[] }[] = [];
  if (expanded || closing) for (const row of shown) {
    const last = groups.at(-1);
    if (last && last.group === row.group) last.rows.push(row);
    else groups.push({ group: row.group, rows: [row] });
  }
  const label = selected?.label ?? (value == null || value === "" ? placeholder : String(value));
  const owner = (expanded || closing) && (trigger.current?.closest('[popover],dialog[open],[role="dialog"]') ?? document.body);
  return <>
    {name && <input type="hidden" name={name} value={selected?.value ?? ""} disabled={disabled} />}
    <button id={base} type="button" role="combobox" ref={trigger} disabled={disabled} {...labels}
      title={title ?? label} aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
      aria-activedescendant={expanded && !search ? active?.id : undefined}
      onClick={() => expanded ? close() : show()} onKeyDown={keyDown}
      className={cn("combobox-trigger inline-flex min-w-0 max-w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-zinc-700 bg-zinc-900 text-left font-medium text-zinc-100 normal-case tracking-normal motion-safe:transition-colors enabled:hover:border-zinc-600 enabled:hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-500 disabled:cursor-not-allowed disabled:opacity-50",
        size === "compact" ? "h-7 px-2 text-xs" : "h-9 px-3 text-sm", expanded && "border-sky-500", className)}>
      {selected ? iconFor?.(selected.value) : placeholderIcon}
      {selected && renderValue ? renderValue(selected.value, label) :
        <span id={base + "-label"} className={cn("min-w-0 flex-1 truncate", !selected && "text-zinc-400")}>{label}</span>}
      <ChevronDown aria-hidden size={14} className={cn("shrink-0 text-zinc-400 motion-safe:transition-transform motion-safe:duration-120", expanded && "rotate-180")} />
    </button>
    {owner && createPortal(
      <div ref={menu} inert={!expanded} data-covers-browser="" className="combobox-menu fixed z-[10000] flex w-max flex-col overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950 text-left text-xs font-normal text-zinc-200 shadow-xl"
        onMouseDown={event => { if (event.target !== input.current) event.preventDefault(); }}
        onClick={event => event.stopPropagation()} onKeyDown={keyDown}>
        {search && <div className="mx-2 flex shrink-0 items-center gap-2 border-b border-zinc-800 px-1">
          <Search size={14} aria-hidden className="shrink-0 text-zinc-400" />
          <input id={base + "-search"} ref={input} role="combobox" aria-label={searchLabel} aria-expanded="true"
            aria-autocomplete="list" aria-controls={listId} aria-activedescendant={active?.id}
            placeholder={searchLabel + "…"} className="h-9 min-w-0 flex-1 bg-transparent text-zinc-100 outline-none placeholder:text-zinc-400"
            value={query} onChange={event => { setQuery(event.target.value); setHighlight(undefined); }} />
        </div>}
        <div role="listbox" id={listId} aria-labelledby={base} className="min-h-0 overflow-y-auto overscroll-contain p-1">
          {groups.map(({ group, rows }, index) => (
            <div key={group?.id ?? index} id={group?.id} role={group ? "group" : "presentation"} aria-label={group?.label}>
              {group && <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-zinc-400">{group.label}</div>}
              {rows.map(row => (
                <div role="option" key={row.id} id={row.id} aria-selected={row === selected} aria-disabled={row.disabled}
                  onPointerMove={() => { if (!row.disabled && active !== row) setHighlight(row.value); }}
                  onClick={() => choose(row)}
                  className={cn("flex min-h-7 items-center gap-2 rounded-md px-2 py-1.5 select-none",
                    row.disabled ? "cursor-not-allowed text-zinc-500" : "cursor-pointer",
                    row === active && "bg-zinc-800 text-zinc-50 forced-colors:outline forced-colors:-outline-offset-1",
                    row === selected && "font-medium")}>
                  {iconFor?.(row.value)}
                  {renderOption ? renderOption(row.value, row.label, row.id) :
                    <span id={row.id + "-label"} className="min-w-0 flex-1 wrap-anywhere">{row.label}</span>}
                  <Check size={14} aria-hidden className={cn("shrink-0 text-sky-400", row !== selected && "invisible")} />
                </div>
              ))}
            </div>
          ))}
        </div>
        {!shown.length && <div role="status" className="px-3 pb-3 text-zinc-400">No matches found</div>}
      </div>, owner)}
  </>;
}
