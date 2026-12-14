import { create } from "zustand";
import type { Command, CommandOwner } from "../agent-commands";
import type { ToolItem } from "./agents";

type State = {
  running: Record<string, Command>;
  selected: Command | null;
  inspect: (key: string | null) => void;
  update: (key: string, owner: CommandOwner, tool: ToolItem) => void;
  finishTurn: (turnId: string) => void;
};

export const useCommands = create<State>((set) => ({
  running: {},
  selected: null,
  inspect: (key) => set(state => ({ selected: key ? state.running[key] ?? null : null })),
  update: (key, owner, tool) => set(state => {
    const previous = state.running[key] ?? (state.selected?.key === key ? state.selected : undefined);
    const active = tool.status === "in_progress";
    if (!active && !previous) return state;
    const now = Date.now();
    const command: Command = {
      ...owner, key, tool, startedAt: previous?.startedAt ?? now,
      endedAt: active ? undefined : previous?.endedAt ?? now,
    };
    const running = { ...state.running };
    if (active) running[key] = command;
    else delete running[key];
    return { running, selected: state.selected?.key === key ? command : state.selected };
  }),
  finishTurn: (turnId) => set(state => {
    const remaining = Object.values(state.running).filter(command => command.tool.turnId === turnId);
    if (!remaining.length) return state;
    const running = { ...state.running };
    let selected = state.selected;
    for (const command of remaining) {
      delete running[command.key];
      if (selected?.key === command.key) {
        selected = { ...command, endedAt: Date.now(), tool: { ...command.tool, status: "interrupted" } };
      }
    }
    return { running, selected };
  }),
}));
