import { ChevronDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";

const MENU_HEIGHT = 320;

type Anchor = { left: number; width: number; top: number | null; bottom: number | null };

type AgentComboboxProps = {
  id: string;
  value: string;
  agents: readonly string[];
  labelFor: (agent: string) => string;
  disabled: boolean;
  onChange: (agent: string) => void;
};

function AgentMark({ id, agent }: { id: string; agent: string }) {
  if (hasAgentBrand(agent)) return <AgentBrandIcon id={id} agent={agent} className="size-3.5" />;
  return (
    <span id={id} className="flex size-3.5 shrink-0 items-center justify-center font-mono text-[10px] font-semibold text-zinc-300">
      {(agent.trim()[0] ?? "A").toUpperCase()}
    </span>
  );
}

export function AgentCombobox({ id, value, agents, labelFor, disabled, onChange }: AgentComboboxProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [box, setBox] = useState<Anchor>({ left: 8, width: 280, top: 0, bottom: null });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return agents;
    return agents.filter((agent) => agent.toLowerCase().includes(needle) || labelFor(agent).toLowerCase().includes(needle));
  }, [agents, labelFor, needle]);

  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 240), window.innerWidth - 16);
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

  const choose = (agent: string) => {
    onChange(agent);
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
        aria-label="Default agent"
        disabled={disabled}
        onClick={() => {
          setQuery("");
          setOpen((current) => !current);
        }}
        className="flex h-7 w-full items-center gap-2 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-left text-xs outline-none focus:border-sky-500 disabled:opacity-50"
      >
        {value ? <AgentMark id={`${id}-icon`} agent={value} /> : null}
        <span id={`${id}-value`} className="min-w-0 flex-1 truncate text-zinc-100">
          {value ? labelFor(value) : "Choose an agent"}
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
                  placeholder="Search agents"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (matches[0]) choose(matches[0]);
                  }}
                  className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <ul id={listId} role="listbox" aria-label="Agents" className="max-h-72 overflow-auto py-1">
                {matches.map((agent, index) => {
                  const active = agent === value;
                  return (
                    <li id={`${id}-option-${index}-row`} key={agent} role="presentation">
                      <button
                        id={`${id}-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => choose(agent)}
                        className={cn("flex w-full items-center gap-2 px-2.5 py-1.5 text-left", active ? "bg-zinc-800 text-zinc-50" : "text-zinc-200 hover:bg-zinc-800")}
                      >
                        <AgentMark id={`${id}-option-${index}-icon`} agent={agent} />
                        <span id={`${id}-option-${index}-text`} className="min-w-0 flex-1">
                          <span id={`${id}-option-${index}-name`} className="block truncate text-sm text-zinc-100">
                            {labelFor(agent)}
                          </span>
                          <span id={`${id}-option-${index}-id`} className="block truncate font-mono text-[11px] text-zinc-500">
                            {agent}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {matches.length === 0 ? (
                  <li id={`${id}-empty`} className="px-2.5 py-2 text-xs text-zinc-500">
                    No agents match.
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
