import { ChevronDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { THINKING_LEVELS } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { ThinkingLevelIcon, thinkingLevelColor } from "../ThinkingLevelIcon";

const MENU_HEIGHT = 320;

type Anchor = { left: number; width: number; top: number | null; bottom: number | null };

type ThinkingComboboxProps = {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  defaultLabel: string;
  offered?: readonly string[] | null;
  onChange: (level: string) => void;
};

export function ThinkingCombobox({ id, label, value, disabled, defaultLabel, offered, onChange }: ThinkingComboboxProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [box, setBox] = useState<Anchor>({ left: 8, width: 240, top: 0, bottom: null });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const options = useMemo(() => [{ id: "" as const, label: defaultLabel, disabled: false }, ...THINKING_LEVELS.map((level) => ({
    ...level,
    disabled: offered != null && !offered.includes(level.id),
  }))], [defaultLabel, offered]);
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return options;
    return options.filter((option) => option.label.toLowerCase().includes(needle) || option.id.toLowerCase().includes(needle));
  }, [needle, options]);
  const selected = options.find((option) => option.id === value) ?? options[0];

  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 220), window.innerWidth - 16);
    let left = rect.left;
    if (left + width > window.innerWidth - 8) left = rect.right - width;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    if (spaceBelow < MENU_HEIGHT && spaceAbove > spaceBelow) {
      setBox({ left, width, top: null, bottom: window.innerHeight - rect.top + 4 });
      return;
    }
    setBox({ left, width, top: rect.bottom + 4, bottom: null });
  };

  useEffect(() => {
    if (!open) return;
    place();
    searchRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    const onPointer = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (buttonRef.current?.contains(target) || document.getElementById(`${id}-menu`)?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [open, id]);

  const choose = (level: string) => {
    if (options.find((option) => option.id === level)?.disabled) return;
    onChange(level);
    setOpen(false);
    setQuery("");
  };

  return (
    <div id={`${id}-control`} className="min-w-0">
      <button
        id={id}
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          setQuery("");
          setOpen((current) => !current);
        }}
        className="flex h-7 w-full items-center gap-2 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-left text-xs outline-none focus:border-sky-500 disabled:opacity-50"
      >
        <ThinkingLevelIcon id={`${id}-icon`} level={selected.id || null} size={14} />
        <span id={`${id}-value`} className={cn("min-w-0 flex-1 truncate", thinkingLevelColor(selected.id || null))}>
          {selected?.label ?? defaultLabel}
        </span>
        <ChevronDown id={`${id}-chevron`} size={13} className="shrink-0 text-zinc-500" />
      </button>
      {open
        ? createPortal(
            <div
              id={`${id}-menu`}
              style={{ position: "fixed", left: box.left, width: box.width, ...(box.bottom !== null ? { bottom: box.bottom } : { top: box.top ?? 0 }) }}
              className="z-50 overflow-hidden rounded-md border border-zinc-700 bg-zinc-950 shadow-xl"
            >
              <div id={`${id}-search-row`} className="border-b border-zinc-800 p-2">
                <input
                  id={`${id}-search`}
                  ref={searchRef}
                  value={query}
                  disabled={disabled}
                  placeholder="Search thinking"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    const first = matches.find((option) => !option.disabled);
                    if (first) choose(first.id);
                  }}
                  className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <ul id={listId} role="listbox" aria-label="Thinking" className="max-h-72 overflow-auto py-1">
                {matches.map((option, index) => {
                  const active = option.id === value;
                  return (
                    <li id={`${id}-option-${index}-row`} key={option.id || "default"} role="presentation">
                      <button
                        id={option.id ? `${id}-${option.id}` : `${id}-default`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        aria-disabled={option.disabled}
                        disabled={option.disabled}
                        title={option.disabled ? `${option.label} is not available for this model.` : undefined}
                        onClick={() => choose(option.id)}
                        className={cn("flex w-full items-center gap-2 px-2.5 py-1.5 text-left", option.disabled ? "cursor-not-allowed text-zinc-500" : active ? "bg-zinc-800 text-zinc-50" : "text-zinc-200 hover:bg-zinc-800")}
                      >
                        <ThinkingLevelIcon id={`${id}-option-${index}-icon`} level={option.id || null} />
                        <span id={`${id}-option-${index}-name`} className={cn("min-w-0 flex-1 truncate text-sm", !option.disabled && thinkingLevelColor(option.id || null))}>
                          {option.label}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {matches.length === 0 ? (
                  <li id={`${id}-empty`} className="px-2.5 py-2 text-xs text-zinc-500">
                    No thinking levels match.
                  </li>
                ) : null}
              </ul>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
