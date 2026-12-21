import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { COMMAND_GROUPS, eventBinding, keybindingLabel, setShortcutCapture } from "@/lib/commands";
import {
  SHORTCUT_COMMANDS,
  keybindingProblem,
  resetShortcut,
  shortcutBinding,
  shortcutChanged,
  shortcutConflicts,
  withShortcut,
  withoutShortcut,
  type ShortcutCommand,
} from "@/lib/shortcuts";

type ShortcutSortColumn = "command" | "group" | "shortcut";
type SortDirection = "asc" | "desc";
type ShortcutSort = { column: ShortcutSortColumn; direction: SortDirection };

const GROUP_ORDER = new Map(COMMAND_GROUPS.map((group, index) => [group, index]));

type ShortcutsSettingsProps = {
  busy: boolean;
  /** False while the panel is covered. An in-progress recording is cancelled. */
  active: boolean;
  value: Record<string, string>;
  error: string | null;
  onChange: (next: Record<string, string>) => void;
  onReset: () => void;
  onSubmit: () => void;
};

export function ShortcutsSettings({ busy, active, value, error, onChange, onReset, onSubmit }: ShortcutsSettingsProps) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ShortcutSort>({ column: "group", direction: "asc" });
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const pendingRef = useRef<string | null>(null);
  valueRef.current = value;
  onChangeRef.current = onChange;

  useEffect(() => {
    if (active) return;
    setRecording(null);
    setPending(null);
    setRecordError(null);
  }, [active]);

  useEffect(() => {
    if (!recording) return;
    setShortcutCapture(true);
    pendingRef.current = null;
    setPending(null);
    let timer = 0;
    const commandId = recording;
    const finish = (binding: string) => {
      window.clearTimeout(timer);
      const problem = keybindingProblem(binding);
      if (problem) {
        pendingRef.current = null;
        setPending(null);
        setRecordError(problem);
        return;
      }
      onChangeRef.current(withShortcut(valueRef.current, commandId, binding));
      setRecordError(null);
      setRecording(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || event.isComposing) return;
      if (event.key === "Escape") {
        window.clearTimeout(timer);
        pendingRef.current = null;
        setPending(null);
        setRecordError(null);
        setRecording(null);
        return;
      }
      const clear = (event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (clear) {
        window.clearTimeout(timer);
        pendingRef.current = null;
        setPending(null);
        onChangeRef.current(withoutShortcut(valueRef.current, commandId));
        setRecordError(null);
        setRecording(null);
        return;
      }
      const pressed = eventBinding(event);
      if (!pressed) return;
      if (!pendingRef.current) {
        const problem = keybindingProblem(pressed);
        if (problem) {
          setRecordError(problem);
          return;
        }
        pendingRef.current = pressed;
        setPending(pressed);
        setRecordError(null);
        timer = window.setTimeout(() => finish(pressed), 900);
        return;
      }
      window.clearTimeout(timer);
      finish(`${pendingRef.current} ${pressed}`);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      setShortcutCapture(false);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [recording]);

  const needle = query.trim().toLowerCase();
  const visible = SHORTCUT_COMMANDS.filter((command) => {
    if (!needle) return true;
    const binding = shortcutBinding(command.id, value);
    const current = binding ? keybindingLabel(binding).toLowerCase() : "";
    const builtIn = command.binding ? keybindingLabel(command.binding).toLowerCase() : "";
    return (
      command.label.toLowerCase().includes(needle) ||
      command.group.toLowerCase().includes(needle) ||
      command.id.includes(needle) ||
      current.includes(needle) ||
      builtIn.includes(needle)
    );
  });
  const rows = [...visible].sort((left, right) => compareShortcuts(left, right, sort, value));
  const recordingCommand = SHORTCUT_COMMANDS.find((command) => command.id === recording) ?? null;
  const customized = SHORTCUT_COMMANDS.some((command) => shortcutChanged(value, command.id));

  const startRecording = (id: string) => {
    if (busy) return;
    if (recording === id) {
      setShortcutCapture(false);
      setRecording(null);
      setRecordError(null);
      return;
    }
    setShortcutCapture(true);
    setRecordError(null);
    setRecording(id);
  };

  const onSort = (column: ShortcutSortColumn) => {
    setSort((current) =>
      current.column === column ? { column, direction: current.direction === "asc" ? "desc" : "asc" } : { column, direction: "asc" },
    );
  };

  return (
    <form
      id="shortcuts-panel-form"
      aria-labelledby="settings-tab-shortcuts"
      className="flex min-h-0 flex-1 flex-col gap-3 px-3 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        setRecording(null);
        onSubmit();
      }}
    >
      <div id="shortcuts-search-field">
        <label id="shortcuts-search-label" htmlFor="shortcuts-search" className="sr-only">
          Filter commands
        </label>
        <input
          id="shortcuts-search"
          type="search"
          value={query}
          disabled={busy}
          placeholder="Filter commands"
          onChange={(event) => setQuery(event.target.value)}
          className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500 disabled:opacity-50"
        />
      </div>
      {recordingCommand ? (
        <p id="shortcuts-recording" className="text-xs text-sky-300" aria-live="polite">
          Recording {recordingCommand.label}. {pending ? `${keybindingLabel(pending)} — press the next key, or wait to keep this.` : "Press a shortcut."}
        </p>
      ) : null}
      {recordError ? (
        <p id="shortcuts-record-error" className="text-sm text-amber-300" role="alert">
          {recordError}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p id="shortcuts-empty" className="text-sm text-zinc-500">
          No commands match that filter.
        </p>
      ) : (
        <div id="shortcuts-table-scroll" className="min-h-0 flex-1 overflow-auto">
          <table id="shortcuts-table" className="w-full border-collapse text-left">
            <caption id="shortcuts-table-caption" className="sr-only">
              Keyboard shortcuts
            </caption>
            <thead id="shortcuts-table-head">
              <tr id="shortcuts-table-header-row">
                <SortHeader id="shortcuts-col-command" column="command" label="Command" sort={sort} onSort={onSort} />
                <SortHeader id="shortcuts-col-group" column="group" label="Group" sort={sort} onSort={onSort} />
                <SortHeader id="shortcuts-col-shortcut" column="shortcut" label="Shortcut" sort={sort} onSort={onSort} />
                <th id="shortcuts-col-actions" scope="col" className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950 px-2 py-1.5 text-left">
                  <span id="shortcuts-col-actions-label" className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                    Actions
                  </span>
                </th>
              </tr>
            </thead>
            <tbody id="shortcuts-table-body">
              {rows.map((command) => (
                <ShortcutRow
                  key={command.id}
                  command={command}
                  busy={busy}
                  value={value}
                  recording={recording === command.id}
                  pending={recording === command.id ? pending : null}
                  onRecord={() => startRecording(command.id)}
                  onReset={() => {
                    setRecording(null);
                    onChange(resetShortcut(value, command.id));
                  }}
                  onClear={() => {
                    setRecording(null);
                    onChange(withoutShortcut(value, command.id));
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div id="shortcuts-footer" className="flex items-center justify-between">
        <button
          id="shortcuts-reset-all"
          type="button"
          disabled={busy || !customized}
          onClick={() => {
            setRecording(null);
            onReset();
          }}
          className="text-xs text-zinc-500 hover:text-zinc-200 disabled:opacity-50"
        >
          Restore defaults
        </button>
      </div>
      {error ? (
        <p id="shortcuts-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function compareShortcuts(left: ShortcutCommand, right: ShortcutCommand, sort: ShortcutSort, value: Record<string, string>) {
  const primary = compareColumn(left, right, sort, value);
  if (primary !== 0) return primary;
  const label = left.label.localeCompare(right.label, undefined, { sensitivity: "base" });
  if (label !== 0) return label;
  return left.id.localeCompare(right.id);
}

function compareColumn(left: ShortcutCommand, right: ShortcutCommand, sort: ShortcutSort, value: Record<string, string>) {
  if (sort.column === "shortcut") {
    const leftBinding = shortcutSortKey(left, value);
    const rightBinding = shortcutSortKey(right, value);
    if (!leftBinding || !rightBinding) {
      if (leftBinding === rightBinding) return 0;
      return leftBinding ? -1 : 1;
    }
    return directedCompare(leftBinding, rightBinding, sort.direction);
  }
  if (sort.column === "group") {
    const delta = (GROUP_ORDER.get(left.group) ?? 0) - (GROUP_ORDER.get(right.group) ?? 0);
    return sort.direction === "asc" ? delta : -delta;
  }
  return directedCompare(left.label, right.label, sort.direction);
}

function shortcutSortKey(command: ShortcutCommand, value: Record<string, string>) {
  const binding = shortcutBinding(command.id, value);
  return binding ? keybindingLabel(binding) : "";
}

function directedCompare(left: string, right: string, direction: SortDirection) {
  const delta = left.localeCompare(right, undefined, { sensitivity: "base" });
  return direction === "asc" ? delta : -delta;
}

function SortHeader({
  id,
  column,
  label,
  sort,
  onSort,
}: {
  id: string;
  column: ShortcutSortColumn;
  label: string;
  sort: ShortcutSort;
  onSort: (column: ShortcutSortColumn) => void;
}) {
  const active = sort.column === column;
  const Icon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      id={id}
      scope="col"
      aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
      className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950 px-2 py-1.5 text-left"
    >
      <button
        id={`${id}-button`}
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          "inline-flex items-center gap-1 text-[11px] font-semibold tracking-wide uppercase",
          active ? "text-zinc-200" : "text-zinc-500 hover:text-zinc-300",
        )}
      >
        <span id={`${id}-label`}>{label}</span>
        <Icon id={`${id}-icon`} size={12} aria-hidden />
      </button>
    </th>
  );
}

function ShortcutRow({
  command,
  busy,
  value,
  recording,
  pending,
  onRecord,
  onReset,
  onClear,
}: {
  command: ShortcutCommand;
  busy: boolean;
  value: Record<string, string>;
  recording: boolean;
  pending: string | null;
  onRecord: () => void;
  onReset: () => void;
  onClear: () => void;
}) {
  const binding = shortcutBinding(command.id, value);
  const changed = shortcutChanged(value, command.id);
  const conflicts = shortcutConflicts(command.id, value);
  const shown = recording ? (pending ? `${keybindingLabel(pending)}…` : "Press keys") : binding ? keybindingLabel(binding) : "None";
  return (
    <tr id={`shortcuts-row-${command.id}`} className="border-b border-zinc-800/80 align-top">
      <td id={`shortcuts-command-${command.id}`} className="px-2 py-2">
        <div id={`shortcuts-copy-${command.id}`} className="min-w-0">
          <div id={`shortcuts-label-row-${command.id}`} className="flex min-w-0 items-center gap-2">
            <span id={`shortcuts-label-${command.id}`} title={command.label} className="truncate text-sm text-zinc-200">
              {command.label}
            </span>
            {changed ? (
              <span id={`shortcuts-changed-${command.id}`} className="shrink-0 text-[10px] tracking-wide text-sky-400 uppercase">
                Custom
              </span>
            ) : null}
          </div>
          {conflicts.length > 0 ? (
            <p id={`shortcuts-conflict-${command.id}`} className="mt-0.5 text-xs text-amber-300">
              Also used by {conflicts.join(", ")}.
            </p>
          ) : null}
        </div>
      </td>
      <td id={`shortcuts-group-${command.id}`} className="px-2 py-2 text-xs whitespace-nowrap text-zinc-400">
        {command.group}
      </td>
      <td id={`shortcuts-binding-cell-${command.id}`} className="px-2 py-1.5">
        <button
          id={`shortcuts-binding-${command.id}`}
          type="button"
          disabled={busy}
          aria-pressed={recording}
          aria-keyshortcuts={binding ?? undefined}
          onClick={onRecord}
          className={cn(
            "h-7 w-full min-w-24 rounded-md border px-2 text-center font-sans text-xs disabled:opacity-50",
            recording
              ? "border-sky-500 bg-sky-500/10 text-sky-200"
              : binding
                ? "border-zinc-700 bg-zinc-950 text-zinc-200 hover:border-zinc-500"
                : "border-dashed border-zinc-700 bg-zinc-950 text-zinc-500 hover:border-zinc-500",
          )}
        >
          <span id={`shortcuts-binding-${command.id}-label`}>{shown}</span>
        </button>
      </td>
      <td id={`shortcuts-actions-${command.id}`} className="px-2 py-2">
        <div id={`shortcuts-action-buttons-${command.id}`} className="flex items-center gap-2">
          <button
            id={`shortcuts-reset-${command.id}`}
            type="button"
            disabled={busy || !changed}
            onClick={onReset}
            className="text-xs text-zinc-500 hover:text-zinc-200 disabled:opacity-40"
          >
            Reset
          </button>
          <button
            id={`shortcuts-clear-${command.id}`}
            type="button"
            disabled={busy || !binding}
            onClick={onClear}
            className="text-xs text-zinc-500 hover:text-zinc-200 disabled:opacity-40"
          >
            Clear
          </button>
        </div>
      </td>
    </tr>
  );
}
