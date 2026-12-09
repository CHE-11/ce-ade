import { useState } from "react";
import { cn } from "../../lib/cn";
import { useLayout } from "../../lib/stores/layout";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { ExplorerPanel } from "../Explorer/ExplorerPanel";
import { SearchPanel } from "../Search/SearchPanel";
import { SecurityPanel } from "../Security/SecurityPanel";
import { SecurityTerminal } from "../Security/SecurityTerminal";
import { SourceControlPanel } from "../SourceControl/SourceControlPanel";

type Props = {
  project: string;
  projectName: string;
  workspace: Workspace;
  ui: GitUi;
  explorerReveal: { path: string; nonce: number } | null;
  searchSeed: { text: string; nonce: number } | null;
  onOpenTerminal: (cwd: string) => void;
};

/** Explorer, search, and source control stay mounted so switching views keeps their state. */
export function SidePanel({ project, projectName, workspace, ui, explorerReveal, searchSeed, onOpenTerminal }: Props) {
  const view = useLayout((state) => state.sideView);
  const [terminalReady, setTerminalReady] = useState(false);

  return (
    <aside id="side-panel" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <div id="side-view-explorer" className={cn("min-h-0 flex-1 flex-col", view === "explorer" ? "flex" : "hidden")}>
        <ExplorerPanel project={project} projectName={projectName} workspace={workspace} reveal={explorerReveal} onOpenTerminal={onOpenTerminal} />
      </div>
      <div id="side-view-search" className={cn("min-h-0 flex-1 flex-col", view === "search" ? "flex" : "hidden")}>
        <SearchPanel project={project} seed={searchSeed} />
      </div>
      <div id="side-view-scm" className={cn("min-h-0 flex-1 flex-col", view === "scm" ? "flex" : "hidden")}>
        <SourceControlPanel workspace={workspace} ui={ui} />
      </div>
      {view === "security" ? (
        <div id="side-view-security" className="flex min-h-0 flex-1 flex-col">
          <div id="side-view-security-actions" className="flex min-h-0 flex-1 flex-col">
            <SecurityPanel
              repoPath={workspace.activePath}
              ready={terminalReady}
              planToken={ui.securityPlanToken}
              onClose={() => useLayout.getState().showSideView("explorer")}
              onRunScript={(path, scriptId) => void workspace.openSecurityScript(path, scriptId)}
              onError={workspace.reportError}
            />
          </div>
          <div id="side-view-security-terminal" className="flex h-[45%] min-h-40 shrink-0 flex-col border-t border-zinc-800">
            <SecurityTerminal path={workspace.activePath} onReady={setTerminalReady} onError={workspace.reportError} />
          </div>
        </div>
      ) : null}
    </aside>
  );
}
