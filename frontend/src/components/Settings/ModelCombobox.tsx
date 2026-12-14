import { ChevronDown, Cpu } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AgentModelQuote } from "../../../../types/git";
import { priceTone, tokenPrice } from "../../lib/agent-models";
import { cn } from "../../lib/cn";

/** Search row plus the tallest list. Used to decide whether the menu opens upward. */
const MENU_HEIGHT = 360;

const TONE = {
  emerald: { text: "text-emerald-300", dot: "bg-emerald-400", row: "bg-emerald-500/10" },
  sky: { text: "text-sky-300", dot: "bg-sky-400", row: "bg-sky-500/10" },
  amber: { text: "text-amber-300", dot: "bg-amber-400", row: "bg-amber-500/10" },
  rose: { text: "text-rose-300", dot: "bg-rose-400", row: "bg-rose-500/10" },
};

type ModelComboboxProps = {
  id: string;
  value: string;
  models: readonly AgentModelQuote[];
  loading: boolean;
  disabled: boolean;
  onChange: (model: string) => void;
  /** Toolbar chip. The menu is the same searchable list. */
  compact?: boolean;
  title?: string;
  /** Replaces the field width. The menu still opens from the button. */
  className?: string;
  /** When false, a typed id that is not in `models` cannot be chosen. */
  allowCustom?: boolean;
  /** Label for the empty choice. */
  emptyLabel?: string;
  /** Shorter field used in settings cards. */
  dense?: boolean;
};

type Anchor = { left: number; width: number; top: number | null; bottom: number | null };

export function ModelCombobox({ id, value, models, loading, disabled, onChange, compact = false, title, className, allowCustom = true, emptyLabel, dense = false }: ModelComboboxProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [box, setBox] = useState<Anchor>({ left: 8, width: 320, top: 0, bottom: null });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = models.find((model) => model.id === value);
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return models;
    return models.filter((model) => model.id.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle));
  }, [models, needle]);
  const typed = query.trim();
  const showCustom = allowCustom && typed.length > 0 && !models.some((model) => model.id.toLowerCase() === typed.toLowerCase());

  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 320), window.innerWidth - 16);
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

  const choose = (model: string) => {
    onChange(model);
    setOpen(false);
    setQuery("");
  };

  return (
    <div id={`${id}-control`} className={className ?? (compact ? "min-w-0 max-w-40 shrink-0" : "min-w-0 flex-1")}>
      <button
        id={id}
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        title={title}
        disabled={disabled}
        onClick={() => {
          setQuery("");
          setOpen((current) => !current);
        }}
        className={
          compact
            ? "flex h-6 max-w-40 min-w-0 items-center gap-1 rounded px-1.5 text-left text-[11px] text-zinc-400 outline-none hover:bg-zinc-800 disabled:opacity-50"
            : dense
              ? "flex h-7 w-full items-center gap-2 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-left text-xs outline-none focus:border-sky-500 disabled:opacity-50"
              : "flex h-8 w-full items-center gap-2 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-left text-sm outline-none focus:border-sky-500 disabled:opacity-50"
        }
      >
        {compact ? <Cpu id={`${id}-icon`} size={12} className="shrink-0" /> : null}
        <span id={`${id}-value`} className={cn("min-w-0 truncate", compact ? "" : "flex-1 text-zinc-100")}>
          {selected ? selected.name : value ? value : loading ? "Loading models…" : (emptyLabel ?? (compact ? "Default model" : "Default"))}
        </span>
        {!compact && selected ? <ModelPrice id={id} model={selected} /> : null}
        {!compact ? <ChevronDown id={`${id}-chevron`} size={13} className="shrink-0 text-zinc-500" /> : null}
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
                  placeholder="Search models"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (matches[0] && (!showCustom || matches[0].id.toLowerCase().includes(needle))) choose(matches[0].id);
                    else if (showCustom && typed) choose(typed);
                  }}
                  className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <ul id={listId} role="listbox" aria-label="Models" className="max-h-72 overflow-auto py-1">
                <li id={`${id}-default-row`} role="presentation">
                  <button
                    id={`${id}-default`}
                    type="button"
                    role="option"
                    aria-selected={value === ""}
                    onClick={() => choose("")}
                    className={cn("flex w-full items-center px-2.5 py-1.5 text-left text-sm", value === "" ? "bg-zinc-800 text-zinc-50" : "text-zinc-300 hover:bg-zinc-800")}
                  >
                    {emptyLabel ?? "Default"}
                  </button>
                </li>
                {matches.map((model, index) => {
                  const priced = Number.isFinite(model.outputPerMillion);
                  const tone = priced ? TONE[priceTone(model.outputPerMillion)] : null;
                  const active = model.id === value;
                  return (
                    <li id={`${id}-option-${index}-row`} key={model.id} role="presentation">
                      <button
                        id={`${id}-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => choose(model.id)}
                        className={cn("flex w-full items-center gap-2 px-2.5 py-1.5 text-left", active && tone ? tone.row : "hover:bg-zinc-800", active && !tone && "bg-zinc-800")}
                      >
                        <span id={`${id}-option-${index}-dot`} className={cn("size-2 shrink-0 rounded-full", tone?.dot ?? "bg-zinc-500")} aria-hidden="true" />
                        <span id={`${id}-option-${index}-text`} className="min-w-0 flex-1">
                          <span id={`${id}-option-${index}-name`} className="block truncate text-sm text-zinc-100">
                            {model.name}
                          </span>
                          <span id={`${id}-option-${index}-id`} className="block truncate font-mono text-[11px] text-zinc-500">
                            {model.id}
                          </span>
                        </span>
                        <ModelPrice id={`${id}-option-${index}`} model={model} />
                      </button>
                    </li>
                  );
                })}
                {showCustom ? (
                  <li id={`${id}-custom-row`} role="presentation">
                    <button
                      id={`${id}-custom`}
                      type="button"
                      role="option"
                      aria-selected={false}
                      onClick={() => choose(typed)}
                      className="flex w-full items-center px-2.5 py-1.5 text-left text-sm text-zinc-200 hover:bg-zinc-800"
                    >
                      <span id={`${id}-custom-label`} className="min-w-0 flex-1 truncate">
                        Use {typed}
                      </span>
                    </button>
                  </li>
                ) : null}
                {!loading && matches.length === 0 && !showCustom ? (
                  <li id={`${id}-empty`} className="px-2.5 py-2 text-xs text-zinc-500">
                    No models match.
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

export function ModelPrice({ id, model }: { id: string; model: AgentModelQuote }) {
  if (!Number.isFinite(model.inputPerMillion) || !Number.isFinite(model.outputPerMillion)) return null;
  const tone = TONE[priceTone(model.outputPerMillion)];
  return (
    <span id={`${id}-price`} title="Input / output, USD per million tokens" className={cn("shrink-0 text-right font-mono text-[11px] leading-4 tabular-nums", tone.text)}>
      <span id={`${id}-price-input`}>{tokenPrice(model.inputPerMillion)}</span>
      <span id={`${id}-price-split`} className="text-zinc-600">
        {" "}
        /{" "}
      </span>
      <span id={`${id}-price-output`}>{tokenPrice(model.outputPerMillion)}</span>
    </span>
  );
}
