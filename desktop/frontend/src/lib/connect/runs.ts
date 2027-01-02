import { useLayoutEffect } from "react";
import { create } from "zustand";
import type { Control, Runs, Session } from "../../../../../companion/src/lib/daemon";
import { selectedAgent, useConnect } from "../stores/connect";
import { useLayout, type LayoutState } from "../stores/layout";

type Task = Runs["tasks"][number];
export type AgentRun = Runs["runs"][number];
export type RunList = Omit<AgentRun, "text">[];
export type AgentRuns = {
  host: string;
  workspace: string;
  data?: Runs;
  list: RunList;
  selected?: string;
  error: string;
  busy: boolean;
  refresh: () => void;
  show: (id: string) => void;
  launch: (task?: Task) => void;
  control: (run: string, action: Control) => Promise<boolean>;
};

export const useAgentRuns = create<{ current?: AgentRuns }>(() => ({}));

function showing(layout: LayoutState) {
  const runs = (tool: string | null) => tool === "terminal" || tool === "tasks";
  return !layout.zen && (layout.bottomOpen && !layout.bottomCollapsed && runs(layout.bottomTab)
    || layout.left.open && runs(layout.left.active) || layout.right.open && runs(layout.right.active));
}

// One reader for the selected worktree. Keep remote IDs, task revisions and
// output out of the local PTY store, whose entries actually start processes.
export function useFollowAgentRuns(host: string, session: Session, workspace: string | undefined, enabled: boolean) {
  useLayoutEffect(() => {
    if (!enabled || !workspace || !session.online) return;
    const { client } = session;
    const scope = { workspace };
    let live = true;
    let revision = 0;
    let timer: number | undefined;
    const active = () => live && selectedAgent(useConnect.getState())?.id === host;
    function publish(change: Partial<AgentRuns>) {
      if (!active()) return;
      current = { ...current, ...change };
      useAgentRuns.setState({ current });
    }
    async function refresh() {
      if (!active() || current.busy) return;
      window.clearTimeout(timer);
      const request = ++revision;
      try {
        const data = await client.call("runs", scope);
        if (!active() || request !== revision) return;
        // Avoid redrawing the tree and badges for each output chunk.
        const rows = data.runs.map(({ id, task, mine, exit }) => ({ id, task, mine, exit }));
        const list = JSON.stringify(rows) === JSON.stringify(current.list) ? current.list : rows;
        const selected = list.some(run => run.id === current.selected) ? current.selected : list.at(-1)?.id;
        publish({ data, list, selected, error: actionError });
      } catch (error) {
        if (request === revision) publish({ data: undefined, list: [], error: String(error) });
      }
      if (active() && request === revision) {
        timer = window.setTimeout(refresh, !document.hidden && showing(useLayout.getState()) ? 1200 : 15000);
      }
    }
    let actionError = "";
    async function perform(call: () => Promise<unknown>) {
      if (!active() || current.busy) return false;
      revision++;
      window.clearTimeout(timer);
      actionError = "";
      publish({ busy: true, error: "" });
      try {
        await call();
        return active();
      } catch (error) {
        actionError = String(error);
        return false;
      } finally {
        publish({ busy: false, error: actionError });
        void refresh();
      }
    }
    function show(id: string) {
      if (!active()) return;
      publish({ selected: id });
      useLayout.getState().showTool("terminal");
    }
    let current: AgentRuns = {
      host, workspace, list: [], busy: false, error: "", show,
      refresh() { actionError = ""; void refresh(); },
      launch(task) {
        if (!active() || current.busy) return;
        if (!task) useLayout.getState().showTool("terminal");
        void perform(async () => {
          const run = await client.call("launch", { ...scope, task: task?.name, revision: task?.revision });
          publish({ selected: run.id });
        });
      },
      control: (run, action) => run === current.selected
        ? perform(() => client.call("control", { ...scope, run, action }))
        : Promise.resolve(false),
    };
    useAgentRuns.setState({ current });
    void refresh();
    const unsubscribe = useLayout.subscribe((next, before) => {
      if (showing(next) && !showing(before)) void refresh();
    });
    return () => {
      live = false;
      window.clearTimeout(timer);
      unsubscribe();
      useAgentRuns.setState({ current: undefined });
    };
  }, [host, session, workspace, enabled]);
}
