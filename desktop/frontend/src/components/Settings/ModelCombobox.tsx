import { ChevronDown, Cpu, Files, Image } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import type { AgentModelQuote } from "../../../../types/git";
import { attachmentSupport, filterPickerModels, modelInputs, modelIntelligence, priceTone, tokenPrice, type ModelFilters } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { ThinkingLevelIcon } from "../ThinkingLevelIcon";

/** Search and pinned filters plus the tallest list. */
const MENU_HEIGHT = 416;
const NO_FILTERS: ModelFilters = { files: false, images: false, intelligence: null };
const INPUTS = {
  files: { icon: Files, label: "Accepts files", hint: "File input, documents or multiple media types" },
  images: { icon: Image, label: "Images only", hint: "Images are the only supported attachment type" },
};
const TIERS = {
  low: { label: "Low", hint: "No reasoning support advertised" },
  medium: { label: "Med", hint: "Reasoning supported without advertised high effort" },
  high: { label: "High", hint: "High or greater reasoning effort supported" },
};

function filterStyle(active: boolean) {
  return cn("flex h-6 flex-1 items-center justify-center gap-1 rounded border px-1 outline-none focus-visible:ring-2 focus-visible:ring-sky-400",
    active ? "border-sky-500/50 bg-sky-500/10 text-sky-300" : "border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100");
}

function ModelFilterBar({ id, filters, onChange }: { id: string; filters: ModelFilters; onChange: (next: ModelFilters) => void }) {
  return (
    <div id={id + "-filters"} className="mt-2 flex flex-col gap-1 text-xs">
      <div id={id + "-inputs"} role="group" aria-label="Attachment support" className="flex gap-1">
        {(["files", "images"] as const).map(key => {
          const { icon: Icon, label, hint } = INPUTS[key];
          return (
            <button id={id + "-" + key} key={key} type="button" title={hint} aria-pressed={filters[key]}
              className={filterStyle(filters[key])} onClick={() => onChange({ ...filters, [key]: !filters[key] })}>
              <Icon id={id + "-" + key + "-icon"} size={13} aria-hidden="true" />{label}
            </button>
          );
        })}
      </div>
      <div id={id + "-intelligence"} role="group" aria-label="Estimated intelligence" className="flex items-center gap-1">
        <span id={id + "-intelligence-label"} title="Estimated from reasoning support" className="pr-1 text-zinc-400">Intelligence</span>
        {(["low", "medium", "high"] as const).map(level => {
          const active = filters.intelligence === level;
          return (
            <button id={id + "-" + level} key={level} type="button" title={TIERS[level].hint} aria-pressed={active}
              className={filterStyle(active)} onClick={() => onChange({ ...filters, intelligence: active ? null : level })}>
              <ThinkingLevelIcon id={id + "-" + level + "-icon"} level={level} size={14} />{TIERS[level].label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ModelIcons({ id, model }: { id: string; model: AgentModelQuote }) {
  const support = attachmentSupport(model);
  const level = modelIntelligence(model);
  const input = support && INPUTS[support];
  const formats = modelInputs(model)?.filter(value => value !== "text").join(", ");
  const description = input && (formats ? input.label + " (" + formats + ")" : input.label);
  const estimate = level && `Estimated intelligence ${TIERS[level].label} · ${TIERS[level].hint}`;
  return (
    <span id={id + "-icons"} className="grid grid-cols-[1rem_1rem] place-items-center gap-2">
      {input && <span id={id + "-input"} role="img" aria-label={description} title={description} className="col-start-1 text-zinc-400">
        <input.icon id={id + "-input-icon"} size={14} aria-hidden="true" />
      </span>}
      {level && <span id={id + "-tier"} role="img" aria-label={estimate} title={estimate} className="col-start-2">
        <ThinkingLevelIcon id={id + "-tier-icon"} level={level} size={16} />
      </span>}
    </span>
  );
}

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
  statusFor?: (id: string) => { disabled: boolean; note: string; detail: string } | undefined;
  /** Toolbar chip. The menu is the same searchable list. */
  compact?: boolean;
  title?: string;
  /** Replaces the field width. The menu still opens from the button. */
  className?: string;
  /** When false, a typed id that is not in `models` cannot be chosen. */
  allowCustom?: boolean;
  excludedIds?: readonly string[];
  /** Also exclude custom IDs and previously saved choices that match Model Ignore. */
  ignored?: (id: string) => boolean;
  allowEmpty?: boolean;
  /** Label for the empty choice. */
  emptyLabel?: string;
  /** Shorter field used in settings cards. */
  dense?: boolean;
  /** Right-click the trigger or a model row. An open list stays open so the chosen row stays visible. */
  onDefaultMenu?: (event: ReactMouseEvent<HTMLButtonElement>, model: string) => void;
};

type Anchor = { left: number; width: number; maxHeight: number } & ({ top: number } | { bottom: number });

export function ModelCombobox({ id, value, models, loading, disabled, onChange, statusFor, compact = false, title, className, allowCustom = true, excludedIds, ignored, allowEmpty = true, emptyLabel, dense = false, onDefaultMenu }: ModelComboboxProps) {
  const listId = useId();
  const [box, setBox] = useState<Anchor | null>(null);
  const open = box !== null;
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(NO_FILTERS);
  const [highlight, setHighlight] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = models.find((model) => model.id === value);
  const needle = query.trim().toLowerCase();
  const filtered = filters.files || filters.images || filters.intelligence !== null;
  const matches = useMemo(() => !needle && !filtered ? models : filterPickerModels(models, needle, filters), [models, needle, filters, filtered]);
  const typed = query.trim();
  // Custom IDs and the default have no guaranteed capabilities.
  const showCustom = !filtered && allowCustom && typed.length > 0 && !ignored?.(typed)
    && !excludedIds?.some(id => id.toLowerCase() === needle)
    && !models.some((model) => model.id.toLowerCase() === needle);
  const showEmpty = allowEmpty && !filtered;
  const statuses = useMemo(() => open && statusFor
    ? new Map(["", ...models.map(model => model.id)].map(id => [id, statusFor(id)])) : undefined, [open, statusFor, models]);
  const defaultStatus = statuses?.get("");
  const options = matches.map(model => model.id).filter(id => !statuses?.get(id)?.disabled);
  const preferred = showCustom && !options[0]?.toLowerCase().includes(needle) ? typed : options[0];
  if (showEmpty && !defaultStatus?.disabled) options.unshift("");
  if (showCustom) options.push(typed);
  const candidate = highlight !== null && options.includes(highlight)
    ? highlight
    : needle || filtered ? preferred : selected?.id ?? "";
  const current = candidate !== undefined && options.includes(candidate) ? candidate : undefined;
  const index = current === undefined ? -1 : options.indexOf(current);
  // Disabled rows are still rendered, so their DOM indices differ from keyboard indices.
  const rowIndex = matches.findIndex(model => model.id === current);
  const activeId = current === undefined ? undefined : current === "" ? `${id}-default`
    : rowIndex < 0 ? `${id}-custom` : `${id}-option-${rowIndex}`;
  const highlightStyle = "ring-1 ring-inset ring-sky-400";

  useLayoutEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId, query, filters]);

  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 384), window.innerWidth - 16);
    let left = rect.left;
    if (left + width > window.innerWidth - 8) left = rect.right - width;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    if (spaceBelow < MENU_HEIGHT && spaceAbove > spaceBelow) {
      setBox({ left, width, bottom: window.innerHeight - rect.top + 4, maxHeight: spaceAbove - 12 });
      return;
    }
    setBox({ left, width, top: rect.bottom + 4, maxHeight: spaceBelow - 12 });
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
    if (statuses?.get(model)?.disabled) return;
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
          setFilters(NO_FILTERS);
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
          {selected ? selected.name : value && !ignored?.(value) ? value : loading ? "Loading models…" : (emptyLabel ?? (compact ? "Default model" : "Default"))}
        </span>
        {!compact && selected ? <ModelPrice id={id} model={selected} /> : null}
        {!compact ? <ChevronDown id={`${id}-chevron`} size={13} className="shrink-0 text-zinc-500" /> : null}
      </button>
      {open
        ? createPortal(
            <div
              id={`${id}-menu`}
              style={{ position: "fixed", ...box }}
              className="z-50 flex flex-col overflow-hidden rounded-md border border-zinc-700 bg-zinc-950 shadow-xl"
            >
              <div id={`${id}-search-row`} className="shrink-0 border-b border-zinc-800 p-2">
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
                    if (!options.length) return;
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    const start = index < 0 && step < 0 ? 0 : index;
                    setHighlight(options[(start + step + options.length) % options.length]);
                  }}
                  className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500"
                />
                <ModelFilterBar id={id} filters={filters} onChange={next => {
                  setFilters(next);
                  setHighlight(null);
                  searchRef.current?.focus({ preventScroll: true });
                }} />
              </div>
              {/* Share the widest price column across rows so prices never push individual icons left. */}
              <ul id={listId} role="listbox" aria-label="Models"
                className="grid max-h-72 grid-cols-[auto_minmax(0,1fr)_auto_max-content] gap-x-2 overflow-auto py-1 [&>li]:col-span-full">
                {showEmpty && <li id={`${id}-default-row`} role="presentation">
                  <button
                    id={`${id}-default`}
                    type="button"
                    role="option"
                    aria-selected={value === ""}
                    disabled={defaultStatus?.disabled}
                    title={defaultStatus?.detail}
                    onClick={() => choose("")}
                    onContextMenu={(event) => openDefaultMenu(event, "")}
                    className={cn("flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm disabled:cursor-not-allowed disabled:opacity-60", value === "" ? "bg-zinc-800 text-zinc-50" : "text-zinc-300 hover:bg-zinc-800", current === "" && highlightStyle)}
                  >
                    {emptyLabel ?? "Default"}
                    {defaultStatus && <span id={`${id}-default-note`} className={cn("truncate text-[11px]", !defaultStatus.disabled && "text-amber-400")}>{defaultStatus.note}</span>}
                  </button>
                </li>}
                {matches.map((model, index) => {
                  const priced = Number.isFinite(model.outputPerMillion);
                  const tone = priced ? TONE[priceTone(model.outputPerMillion)] : null;
                  const active = model.id === value;
                  const status = statuses?.get(model.id);
                  return (
                    <li id={`${id}-option-${index}-row`} key={model.id} role="presentation" className="grid grid-cols-subgrid">
                      <button
                        id={`${id}-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        disabled={status?.disabled}
                        title={model.name + " · " + model.id + (status ? "\n" + status.detail : "")}
                        onClick={() => choose(model.id)}
                        onContextMenu={(event) => openDefaultMenu(event, model.id)}
                        className={cn("col-span-full grid grid-cols-subgrid items-center px-2.5 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-60", active && tone ? tone.row : "enabled:hover:bg-zinc-800", active && !tone && "bg-zinc-800", current === model.id && highlightStyle)}
                      >
                        <span id={`${id}-option-${index}-dot`} className={cn("size-2 shrink-0 rounded-full", tone?.dot ?? "bg-zinc-500")} aria-hidden="true" />
                        <span id={`${id}-option-${index}-text`} className="min-w-0">
                          <span id={`${id}-option-${index}-name`} className="block truncate text-sm text-zinc-100">
                            {model.name}
                          </span>
                          <span id={`${id}-option-${index}-id`} className="block truncate font-mono text-[11px] text-zinc-500">
                            {model.id}
                          </span>
                          {status && <span id={`${id}-option-${index}-note`} className={cn("block truncate text-[11px] tabular-nums", status.disabled ? "text-zinc-300" : "text-amber-400")}>{status.note}</span>}
                        </span>
                        <ModelIcons id={`${id}-option-${index}`} model={model} />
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
