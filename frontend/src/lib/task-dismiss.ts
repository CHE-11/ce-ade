import type { TerminalTab } from "./stores/terminals";

export type TaskDismiss = {
  project: string;
  name: string;
  runId: number;
  terminalId: number | null;
  reply: string;
};

type TerminalStore = { terminals: TerminalTab[]; remove: (key: string) => void };

export function dismissTaskTerminal(get: () => TerminalStore, request: TaskDismiss) {
  const matches = (tab: TerminalTab) => tab.project === request.project &&
    tab.task === request.name && tab.taskRunId === request.runId;
  const tab = get().terminals.find(matches);
  if (!tab) return true;
  // A failed launch may have reserved a native ID before the tab received it.
  if (tab.id && tab.id !== request.terminalId) return false;
  get().remove(tab.key);
  return !get().terminals.some(matches);
}
