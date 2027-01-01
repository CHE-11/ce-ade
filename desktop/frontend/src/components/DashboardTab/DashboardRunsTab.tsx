import { RunawayMonitorCard } from "./RunawayMonitorCard";
import { SwarmMonitorCard } from "./SwarmMonitorCard";
import { TasksControlPanel } from "./TasksControlPanel";
import type { Dashboard } from "./useDashboard";

type Props = {
  id: string;
  data: Dashboard;
  projectId: string | null;
  query: string;
  onShowAgent: () => void;
};

export function DashboardRunsTab({ id, data, projectId, query, onShowAgent }: Props) {
  return (
    <div id={id} className="space-y-6">
      <div id={`${id}-autonomous`} className="grid min-w-0 grid-cols-1 gap-6 @5xl:grid-cols-2">
        <SwarmMonitorCard id={`${id}-swarms`} data={data} projectId={projectId} query={query} />
        <RunawayMonitorCard id={`${id}-runaway`} data={data} projectId={projectId} query={query} onShowAgent={onShowAgent} />
      </div>
      <TasksControlPanel id={`${id}-tasks`} data={data} projectId={projectId} query={query} onShowAgent={onShowAgent} />
    </div>
  );
}
