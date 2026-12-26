import { ChevronDown, Cpu } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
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
  /** Right-click the trigger or a model row. An open list stays open so the chosen row stays visible. */
  onDefaultMenu?: (event: ReactMouseEvent<HTMLButtonElement>, model: string) => void;
};

type Anchor = { left: number; width: number } & ({ top: number } | { bottom: number });

export function ModelCombobox({ id, value, models, loading, disabled, onChange, compact = false, title, className, allowCustom = true, emptyLabel, dense = false, onDefaultMenu }: ModelComboboxProps) {
  const listId = useId();
  const [box, setBox] = useState<Anchor | null>(null);
  const open = box !== null;
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string | null>(null);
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
  const options = ["", ...matches.map((model) => model.id)];
  if (showCustom) options.push(typed);
  const preferred = showCustom && !matches[0]?.id.toLowerCase().includes(needle) ? typed : matches[0]?.id;
  const current = highlight !== null && options.includes(highlight)
    ? highlight
    : needle ? preferred : selected?.id ?? "";
  const index = current === undefined ? -1 : options.indexOf(current);
  const activeId = index < 0 ? undefined : index === 0 ? `${id}-default`
    : index > matches.length ? `${id}-custom` : `${id}-option-${index - 1}`;
  const highlightStyle = "ring-1 ring-inset ring-sky-400";

  useLayoutEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId, query]);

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
      setBox({ left, width, bottom: window.innerHeight - rect.top + 4 });
      return;
    }
    setBox({ left, width, top: rect.bottom + 4 });
  };

  useLayoutEffect(() => {
    if (!open) return;
    searchRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const nested = document.querySelector("[data-nested-menu]");
      event.preventDefault();
      if (!nested) event.stopPropagation();
      setBox(null);
      setQuery("");
      if (!nested) buttonRef.current?.focus({ preventScroll: true });
    };
    const onPointer = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (buttonRef.current?.contains(target) || document.getElementById(`${id}-menu`)?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-nested-menu]")) return;
      setBox(null);
    };
    const onNestedClick = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-nested-menu]")) {
        setBox(null);
        setQuery("");
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("click", onNestedClick);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("click", onNestedClick);
    };
  }, [open, id]);

  const choose = (model: string) => {
    onChange(model);
    setBox(null);
    setQuery("");
    buttonRef.current?.focus({ preventScroll: true });
  };

  const openDefaultMenu = (event: ReactMouseEvent<HTMLButtonElement>, model: string) => {
    if (!onDefaultMenu) return;
    event.preventDefault();
    event.stopPropagation();
    onDefaultMenu(event, model);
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
        onKeyDown={(event) => {
          if (open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.click();
        }}
        onClick={() => {
          setQuery("");
          setHighlight(null);
          if (open) setBox(null);
          else place();
        }}
        onContextMenu={(event) => openDefaultMenu(event, value)}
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
              style={{ position: "fixed", ...box }}
              className="z-50 overflow-hidden rounded-md border border-zinc-700 bg-zinc-950 shadow-xl"
            >
              <div id={`${id}-search-row`} className="border-b border-zinc-800 p-2">
                <input
                  id={`${id}-search`}
                  ref={searchRef}
                  role="combobox"
                  aria-label="Search models"
                  aria-expanded={true}
                  aria-controls={listId}
                  aria-activedescendant={activeId}
                  value={query}
                  disabled={disabled}
                  placeholder="Search models"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setHighlight(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key !== "Enter" && event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.key === "Enter") {
                      if (current !== undefined) choose(current);
                      return;
                    }
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    setHighlight(options[(index + step + options.length) % options.length]);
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
                    onContextMenu={(event) => openDefaultMenu(event, "")}
                    className={cn("flex w-full items-center px-2.5 py-1.5 text-left text-sm", value === "" ? "bg-zinc-800 text-zinc-50" : "text-zinc-300 hover:bg-zinc-800", current === "" && highlightStyle)}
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
                        onContextMenu={(event) => openDefaultMenu(event, model.id)}
                        className={cn("flex w-full items-center gap-2 px-2.5 py-1.5 text-left", active && tone ? tone.row : "hover:bg-zinc-800", active && !tone && "bg-zinc-800", current === model.id && highlightStyle)}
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
                      className={cn("flex w-full items-center px-2.5 py-1.5 text-left text-sm text-zinc-200 hover:bg-zinc-800", current === typed && highlightStyle)}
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
            // Keep nested menus in the native popover's top layer and dismissal boundary.
            buttonRef.current?.closest("[popover]") ?? document.body,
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
