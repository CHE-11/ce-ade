import { ChevronDown, SquareTerminal } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";
import type { ShellOption } from "../../../../../types/workbench";
import { listTerminalShells } from "../../../lib/workbench-client";
import { domId, messageOf } from "../../../lib/tree";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";

type Anchor = { x: number; y: number; right: number };

const WINDOWS = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

function fallbackShells(): ShellOption[] {
  if (WINDOWS) {
    return [
      { id: "powershell.exe", label: "PowerShell", detail: "5.1", group: "Windows", program: "powershell.exe", defaultShell: true },
      { id: "cmd.exe", label: "Command Prompt", detail: "cmd", group: "Windows", program: "cmd.exe", defaultShell: false },
    ];
  }
  return [
    { id: "zsh", label: "zsh", detail: "zsh", group: "Unix", program: "zsh", defaultShell: false },
    { id: "bash", label: "Bash", detail: "bash", group: "Unix", program: "bash", defaultShell: true },
    { id: "sh", label: "sh", detail: "sh", group: "Unix", program: "sh", defaultShell: false },
  ];
}

function shellGroupLabel(name: string) {
  if (name === "Unix") return WINDOWS ? "Linux and Bash" : "Unix";
  return name;
}

function shellGroups(options: ShellOption[]) {
  const order = ["Windows", "Unix", "Other"];
  const groups: { name: string; options: ShellOption[] }[] = [];
  for (const option of options) {
    const name = option.group || "Other";
    const existing = groups.find((group) => group.name === name);
    if (existing) existing.options.push(option);
    else groups.push({ name, options: [option] });
  }
  const rank = (name: string) => {
    const index = order.indexOf(name);
    return index < 0 ? order.length : index;
  };
  groups.sort((left, right) => rank(left.name) - rank(right.name));
  return groups;
}

type Props = {
  id: string;
  disabled?: boolean;
  menuLabel?: string;
  menuActions?: { id: string; icon: ReactNode; label: string; disabled?: boolean; title?: string; run: () => void }[];
  label: string;
  icon: ReactNode;
  buttonClassName: string;
  chevronClassName: string;
  onOpen: () => void;
  onChoose: (option: ShellOption) => void;
};

/** Split button with optional actions above the available terminal shells. */
export function TerminalShellControl({ id, disabled = false, label, menuLabel = "Choose a shell", menuActions,
  icon, buttonClassName, chevronClassName, onOpen, onChoose }: Props) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [options, setOptions] = useState<ShellOption[] | null>(null);
  const [error, setError] = useState("");

  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (anchor) {
      setAnchor(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    setAnchor({ x: rect.right, y: rect.bottom + 4, right: rect.right });
    if (disabled) return;
    void listTerminalShells()
      .then((next) => {
        setOptions(next);
        setError("");
      })
      .catch((caught: unknown) => {
        setError(messageOf(caught));
        setOptions((current) => (current && current.length > 0 ? current : fallbackShells()));
      });
  };

  return (
    <div id={`${id}-split`} className="flex items-center">
      <button id={id} type="button" title={label} aria-label={label} disabled={disabled} onClick={onOpen} className={buttonClassName}>
        {icon}
      </button>
      <button
        id={`${id}-chevron`}
        type="button"
        title={menuLabel}
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        disabled={disabled && !menuActions?.length}
        onClick={toggle}
        className={chevronClassName}
      >
        <ChevronDown id={`${id}-chevron-icon`} size={12} strokeWidth={2} />
      </button>
      {anchor ? (
        <TerminalShellMenu
          id={`${id}-menu`}
          anchor={anchor}
          menuLabel={menuLabel}
          menuActions={menuActions}
          options={disabled ? undefined : options}
          error={disabled ? "" : error}
          onClose={() => setAnchor(null)}
          onChoose={(option) => {
            setAnchor(null);
            onChoose(option);
          }}
        />
      ) : null}
    </div>
  );
}

function TerminalShellMenu({
  id,
  anchor,
  menuLabel,
  menuActions,
  options,
  error,
  onClose,
  onChoose,
}: {
  id: string;
  anchor: Anchor;
  menuLabel: string;
  menuActions?: Props["menuActions"];
  options: ShellOption[] | null | undefined;
  error: string;
  onClose: () => void;
  onChoose: (option: ShellOption) => void;
}) {
  const ready = options == null ? options : options.length > 0 ? options : fallbackShells();
  const groups = ready ? shellGroups(ready) : [];
  const keys = "1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const shortcut = (index: number) => menuActions && keys[index] ? (
    <kbd id={`${id}-key-${index}`} className="rounded border border-zinc-700 px-1 font-mono text-[0.85em] text-zinc-400">
      {keys[index]}
    </kbd>
  ) : null;
  let shellIndex = menuActions?.length ?? 0;
  return (
    <ContextMenu
      key={ready === null ? "loading" : String(ready?.length)}
      id={id}
      label={menuLabel}
      x={anchor.x}
      y={anchor.y}
      anchorRight={anchor.right}
      alignRight={Boolean(menuActions)}
      className={menuActions ? "max-h-[calc(100vh-16px)] min-w-64 overflow-y-auto" : "max-h-80 min-w-60 overflow-y-auto"}
      onKeyDown={event => {
        if (!menuActions || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing || event.key.length !== 1) return;
        const index = keys.indexOf(event.key.toUpperCase());
        if (index < 0) return;
        const item = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[index];
        if (!item) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) item.click();
      }}
      onClose={onClose}
    >
      {menuActions && <>
        {menuActions.map(({ run, ...action }, index) => (
          <ContextMenuItem key={action.id} {...action} trailing={shortcut(index)} onClick={() => { onClose(); run(); }} />
        ))}
        {ready !== undefined && <ContextMenuSeparator id={`${id}-actions-separator`} />}
      </>}
      {error ? (
        <p id={`${id}-error`} title={error} className="px-2 py-1 text-[10px] text-zinc-500">
          Showing the shells that are always available.
        </p>
      ) : null}
      {ready === null ? (
        <p id={`${id}-loading`} className="px-2 py-1.5 text-xs text-zinc-500">
          Looking for shells…
        </p>
      ) : (
        groups.map((group, index) => (
          <div id={domId(`${id}-group`, group.name)} key={group.name}>
            {index > 0 ? <ContextMenuSeparator id={domId(`${id}-separator`, group.name)} /> : null}
            <div id={domId(`${id}-group-label`, group.name)} className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
              {shellGroupLabel(group.name)}
            </div>
            {group.options.map((option) => {
              const itemId = domId(`${id}-shell`, option.id);
              return (
                <ContextMenuItem
                  key={option.id}
                  id={itemId}
                  icon={<SquareTerminal />}
                  label={option.label}
                  title={option.program}
                  trailing={
                    <span id={`${itemId}-hint`} className="flex items-center gap-2 pl-3">
                      <span id={`${itemId}-detail`} className="text-[0.85em] text-zinc-500">
                        {option.defaultShell ? "Default" : option.detail}
                      </span>
                      {shortcut(shellIndex++)}
                    </span>
                  }
                  onClick={() => onChoose(option)}
                />
              );
            })}
          </div>
        ))
      )}
    </ContextMenu>
  );
}
