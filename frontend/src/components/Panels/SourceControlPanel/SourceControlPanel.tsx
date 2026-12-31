import { Combobox } from "@/components/Combobox";
import { GitBranch, KeyRound, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { RepoBranch } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { listBranches } from "../../../lib/git-client";
import { activeTabOf, useEditor } from "../../../lib/stores/editor";
import { baseName, messageOf, pathEquals } from "../../../lib/tree";
import type { Workspace } from "../../../lib/use-git-ui";
import { Button } from "../../Button";

import {WorkspaceSwitch} from "../../Agent/LinkedWorkspace";
export function SourceControlPanel(props:{workspace:Workspace;visible:boolean;instance?:string}){
  return <WorkspaceSwitch repo={props.workspace.activePath} visible={props.visible}><LocalSourceControl {...props}/></WorkspaceSwitch>;
}
function LocalSourceControl({ workspace, visible, instance = "scm" }: {
  workspace: Workspace;
  visible: boolean;
  instance?: string;
}) {
  const { activePath: path, activeStatus: status, repos, diff } = workspace;
  const [revision, refresh] = useState(0);
  const selected = useEditor(state => {
    const tab = activeTabOf(state);
    return tab?.kind === "diff" && path && pathEquals(tab.repo, path) ? tab.path : null;
  });

  return (
    <section id={instance+"-panel"} data-text-find="" className="flex min-h-0 flex-1 flex-col overflow-auto text-xs">
      <header id={instance+"-header"} className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <Combobox id={instance+"-repo"} aria-label="Repository" value={path ?? ""} title={path ?? undefined}
          className="flex-1" disabled={!repos.length}
          onValueChange={picked => workspace.selectRepo(picked, "replace")}>
          {!path && <option id={instance+"-placeholder"} value="" disabled>{workspace.discovering ? "Scanning…" : repos.length ? "Select repository" : "No repositories"}</option>}
          {repos.map((repo, index) => (
            <option id={instance+"-repo-"+index} key={repo.path} value={repo.path}>{repo.name}{repos.length > 1 && " — "+repo.path}</option>
          ))}
        </Combobox>
        <Button id={instance+"-sync-settings"} variant="ghost" size="xs" title="GitHub push and pull settings"
          aria-label="GitHub push and pull settings" onClick={() => useEditor.getState().openSettings("git")}>
          <KeyRound id={instance+"-sync-settings-icon"} className="size-3.5" />
        </Button>
        <Button id={instance+"-refresh"} variant="ghost" size="xs" title="Refresh" aria-label="Refresh"
          disabled={!path || workspace.refreshingActive} onClick={() => {
            refresh(n => n + 1);
            void workspace.refreshActive();
          }}>
          <RefreshCw id={instance+"-refresh-icon"} className={cn("size-3.5", workspace.refreshingActive && "motion-safe:animate-spin")} />
        </Button>
      </header>
      {status?.error ? <p id={instance+"-error"} className="p-3 text-red-400">{status.error}</p> : path && (
        <>
          <details id={instance+"-branches"} className="border-b border-zinc-800">
            <summary id={instance+"-summary"} className="cursor-pointer truncate px-3 py-2 hover:bg-zinc-800" title={status?.branch}>
              <GitBranch id={instance+"-branch-icon"} className="mx-1 inline size-3.5" />
              {status?.branch || "Branches"} {status?.detached && "(detached)"}
            </summary>
            {visible && <Branches key={JSON.stringify([path, status?.branch, status?.branchCount, revision])} path={path} id={instance} />}
          </details>
          <h2 id={instance+"-changes"} className="px-3 py-2 font-medium">Changes {diff?.files.length}
            <button id={instance+"-review"} className="float-right rounded px-1 text-sky-400 hover:bg-zinc-800"
              onClick={() => useEditor.getState().openChanges({ mode: "git", repo: path })}>Review changes</button></h2>
          {!diff?.files.length && <p id={instance+"-empty"} className="px-3 text-zinc-400">
            {workspace.diffLoading ? "Loading…" : diff ? "No changes" : "Diff unavailable"}
          </p>}
          {diff?.files.map((file, index) => {
            const name = baseName(file.path);
            const id = instance+"-file-"+index;
            return (
              <button id={id} key={file.path} type="button" title={file.path} aria-current={selected === file.path}
                className={cn("flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500", selected === file.path && "bg-sky-500/15")}
                onClick={() => useEditor.getState().openChanges({ mode: "git", repo: path, target: file.path })}>
                <span id={id+"-name"} className="truncate">{name}</span>
                <span id={id+"-dir"} className="min-w-0 flex-1 truncate text-zinc-500">{file.path.slice(0, -name.length)}</span>
                <span id={id+"-status"} className="text-zinc-400">{file.status}</span>
              </button>
            );
          })}
        </>
      )}
    </section>
  );
}

function Branches({ path, id }: { path: string; id: string }) {
  const [branches, setBranches] = useState<RepoBranch[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    listBranches(path).then(
      rows => { if (current) setBranches(rows); },
      reason => { if (current) setError(messageOf(reason)); },
    );
    return () => { current = false; };
  }, [path]);

  return (
    <ul id={id+"-branch-list"} className="max-h-48 overflow-auto px-3 pb-2 text-zinc-400">
      {!branches?.length && <li id={id+"-notice"}>{error || (branches ? "No branches" : "Loading…")}</li>}
      {branches?.map((branch, index) => (
        <li id={id+"-branch-"+index} key={branch.kind+":"+branch.name} className={cn("wrap-anywhere py-0.5", branch.current && "font-medium text-sky-400")}>
          {branch.name} · {branch.current ? "current" : branch.kind}
        </li>
      ))}
    </ul>
  );
}
