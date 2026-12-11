import { getCurrentWindow } from "@tauri-apps/api/window";
import { useMemo, useState } from "react";
import { COMMAND_GROUPS, keybindingLabel, type Command, type CommandGroup } from "../../lib/commands";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";

type Props = {
  commands: readonly Command[];
};

type OpenMenu = {
  group: CommandGroup;
  x: number;
  y: number;
};

function itemsForGroup(commands: readonly Command[] | null | undefined, group: CommandGroup) {
  const seen = new Set<string>();
  return (commands ?? []).filter((command) => {
    if (command.group !== group) return false;
    const key = command.label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function AppMenuBar({ commands = [] }: Props) {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const list = commands ?? [];
  const groups = useMemo(
    () => COMMAND_GROUPS.filter((group) => itemsForGroup(list, group).length > 0),
    [list],
  );
  const openItems = open ? itemsForGroup(list, open.group) : [];

  const openGroup = (group: CommandGroup, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setOpen({ group, x: rect.left, y: rect.bottom + 2 });
  };

  const run = (command: Command) => {
    setOpen(null);
    command.run();
  };

  return (
    <div id="app-menu-bar" role="menubar" className="flex h-full shrink-0 items-center">
      {groups.map((group) => {
        const id = `app-menu-${group.toLowerCase()}`;
        const expanded = open?.group === group;
        return (
          <button
            key={group}
            id={id}
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={expanded}
            onClick={(event) => {
              if (expanded) {
                setOpen(null);
                return;
              }
              openGroup(group, event.currentTarget);
            }}
            onMouseEnter={(event) => {
              if (open && open.group !== group) {
                openGroup(group, event.currentTarget);
              }
            }}
            className={`flex h-7 items-center rounded-md px-2 text-xs ${
              expanded ? "bg-zinc-800 text-zinc-100" : "text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
          >
            {group}
          </button>
        );
      })}
      {open ? (
        <ContextMenu
          id={`app-menu-${open.group.toLowerCase()}-panel`}
          label={open.group}
          x={open.x}
          y={open.y}
          onClose={() => setOpen(null)}
          className="min-w-56"
        >
          {openItems.map((command) => (
            <ContextMenuItem
              key={command.id}
              id={`app-menu-item-${command.id}`}
              label={command.label}
              disabled={command.disabled}
              trailing={
                command.keybinding ? (
                  <span id={`app-menu-item-${command.id}-key`} className="pl-6 text-[0.85em] text-zinc-500">
                    {keybindingLabel(command.keybinding)}
                  </span>
                ) : null
              }
              onClick={() => run(command)}
            />
          ))}
          {open.group === "File" ? (
            <>
              <ContextMenuSeparator id="app-menu-file-exit-separator" />
              <ContextMenuItem
                id="app-menu-item-exit"
                label="Exit"
                onClick={() => {
                  setOpen(null);
                  void getCurrentWindow().close();
                }}
              />
            </>
          ) : null}
        </ContextMenu>
      ) : null}
    </div>
  );
}
