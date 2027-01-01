import { useAgentFiles } from "@/lib/connect/agent-files";
import type { Workspace } from "@/lib/use-git-ui";
import { ExplorerPanel } from "./ExplorerPanel";

type Props = { computerId: string; workspace: Workspace; side?: string; projects?: boolean };

/** Use the active Agent workspace, never a Controller filesystem path. */
export function AgentExplorerPanelView({ computerId, workspace, side, projects }: Props) {
  const host = useAgentFiles(state => state.host === computerId ? state.current : undefined);
  const unavailable = useAgentFiles(state => state.host === computerId ? state.unavailable : undefined);
  const close = useAgentFiles(state => projects && state.host === computerId ? state.closeProjectsExplorer : undefined);
  if (projects && !close) return null;
  if (!host) return <p id={side ? `agent-explorer-hint-${side}` : "agent-explorer-hint"} className="m-auto px-4 text-center text-xs text-zinc-400">
    {unavailable ?? "Connect to the computer to browse its files."}
  </p>;
  return <div id={projects ? "projects-agent-explorer" : `side-view-agent-explorer-${side}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <ExplorerPanel host={host} project={host.files.key} projectName={host.title} workspace={workspace} reveal={null}
      onOpenFile={host.open} onClose={close} instance={projects ? "project-files" : undefined}/>
  </div>;
}
