import { useHostFiles } from "@/lib/connect/host-files";
import type { Workspace } from "@/lib/use-git-ui";
import { ExplorerPanel } from "./ExplorerPanel";

type Props = { computerId: string; workspace: Workspace; side?: string; projects?: boolean };

/** Use the active Host workspace, never a Pilot filesystem path. */
export function HostExplorerPanelView({ computerId, workspace, side, projects }: Props) {
  const host = useHostFiles(state => state.host === computerId ? state.current : undefined);
  const unavailable = useHostFiles(state => state.host === computerId ? state.unavailable : undefined);
  const close = useHostFiles(state => projects && state.host === computerId ? state.closeProjectsExplorer : undefined);
  if (projects && !close) return null;
  if (!host) return <p id={side ? `host-explorer-hint-${side}` : "host-explorer-hint"} className="m-auto px-4 text-center text-xs text-zinc-400">
    {unavailable ?? "Connect to the computer to browse its files."}
  </p>;
  return <div id={projects ? "projects-host-explorer" : `side-view-host-explorer-${side}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <ExplorerPanel host={host} project={host.files.key} projectName={host.title} workspace={workspace} reveal={null}
      onOpenFile={host.open} onClose={close} instance={projects ? "project-files" : undefined}/>
  </div>;
}
