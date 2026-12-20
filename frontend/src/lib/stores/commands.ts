import { create } from "zustand";
import type { Command, CommandOwner } from "../agent-commands";
import type { ToolItem } from "./agents";

type Ownership = "active" | "approval" | null;

type State = {
  running: Record<string, Command>;
  history: Record<string, Command>;
  storageError: boolean;
  clearHistory: () => void;
  clearInterrupted: (keys: string[]) => void;
  selected: Command | null;
  inspect: (key: string | null) => void;
  update: (key: string, owner: CommandOwner, tool: ToolItem) => void;
  finishTurn: (turnId: string) => void;
  reconcile: (resolve: (command: Command) => Ownership) => void;
};

// Keys are JSON tuples, so object insertion order tracks completion order.
function retain(history: State["history"], additions: Command[]) {
  const next = { ...history };
  for (const command of additions) next[command.key] = command;
  const keys = Object.keys(next);
  for (let i = 0; i < keys.length - 500; i++) delete next[keys[i]];
  return next;
}

export const useCommands = create<State>((set, get) => ({
  running: {},
  history: {},
  storageError: false,
  clearHistory: () => set(state => ({
    history: {}, selected: state.selected?.endedAt == null ? state.selected : null,
  })),
  clearInterrupted: keys => set(state => {
    const history = { ...state.history };
    let selected = state.selected;
    for (const key of keys) {
      if (history[key]?.tool.status !== "interrupted") continue;
      delete history[key];
      if (selected?.key === key) selected = null;
    }
    return { history, selected };
  }),
  selected: null,
  inspect: (key) => set(state => ({ selected: key ? state.running[key] ?? state.history[key] ?? null : null })),
  update: (key, owner, tool) => set(state => {
    const active = tool.status === "in_progress" || tool.status === "pending";
    const previous = state.running[key] ?? (active ? undefined : state.history[key]);
    const now = Date.now();
    const command: Command = {
      ...owner, key, tool, startedAt: previous?.startedAt ?? now,
      endedAt: active ? undefined : previous?.endedAt ?? now,
      awaitingApproval: active && previous?.awaitingApproval,
    };
    const running = { ...state.running };
    if (active) running[key] = command;
    else delete running[key];
    let history = state.history;
    if (!active) history = retain(history, [command]);
    else if (history[key]) {
      history = { ...history };
      delete history[key];
    }
    return { running, history, selected: state.selected?.key === key ? command : state.selected };
  }),
  finishTurn: turnId => get().reconcile(command =>
    command.tool.turnId === turnId ? null : command.awaitingApproval ? "approval" : "active"),
  reconcile: resolve => set(state => {
    let running = state.running;
    let selected = state.selected;
    const interrupted: Command[] = [];
    for (const command of Object.values(state.running)) {
      const owner = resolve(command);
      const awaitingApproval = owner === "approval";
      if (owner && !!command.awaitingApproval === awaitingApproval) continue;
      if (running === state.running) running = { ...running };
      const next = { ...command, awaitingApproval };
      if (owner) running[command.key] = next;
      else {
        delete running[command.key];
        next.endedAt = Date.now();
        next.tool = { ...command.tool, status: "interrupted" };
        interrupted.push(next);
      }
      if (selected?.key === command.key) selected = next;
    }
    if (running === state.running) return state;
    return { running, history: interrupted.length ? retain(state.history, interrupted) : state.history, selected };
  }),
}));

// Store outputs separately so each completion writes only its own record and
// the ordered key list. Restore before subscribing to avoid replaying writes.
function openHistory() {
  const failed = () => useCommands.setState({ storageError: true });
  const open = indexedDB.open("ce-ade-command-history", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("commands");
  open.onerror = failed;
  open.onsuccess = () => {
    const db = open.result;
    const read = db.transaction("commands");
    const table = read.objectStore("commands");
    const order = table.get("order");
    const records = table.getAll();
    read.onabort = failed;
    read.oncomplete = () => {
      const saved: State["history"] = {};
      for (const item of records.result) if (item.key) saved[item.key] = item;
      const restored = (order.result ?? []).map((key: string) => saved[key]).filter(Boolean);
      const { running, history } = useCommands.getState();
      const merged = retain({}, [...restored, ...Object.values(history)]);
      for (const key of Object.keys(running)) delete merged[key];
      useCommands.setState({ history: merged });

      function persist(next: State["history"], previous: State["history"]) {
        if (next === previous) return;
        try {
          const tx = db.transaction("commands", "readwrite");
          tx.onabort = failed;
          const store = tx.objectStore("commands");
          if (!Object.keys(next).length) store.clear();
          else {
            for (const item of Object.values(next)) {
              if (previous[item.key] !== item) store.put(item, item.key);
            }
            for (const key of Object.keys(previous)) if (!next[key]) store.delete(key);
            store.put(Object.keys(next), "order");
          }
        } catch {
          failed();
        }
      }
      if (Object.keys(history).length || Object.keys(running).length) persist(merged, saved);
      useCommands.subscribe((state, previous) => persist(state.history, previous.history));
    };
  };
}

if (typeof indexedDB !== "undefined") openHistory();
