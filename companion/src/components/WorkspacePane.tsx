import { useState } from "react";
import type { View } from "../lib/feed";
import { HostRuns } from "./HostRuns";
import { WorkspaceFiles } from "./WorkspaceFiles";

type Tool = "files" | "changes" | "runs";
const labels = { files: "Files", changes: "Changes", runs: "Runs" };
const folder = (path = "") => path.split(/[\\/]/).at(-1);

/** The files, changes and runs of the workspaces that a computer shares with this device. */
export function WorkspacePane({ owner, view }: { owner: string; view: View }) {
  const { shared, session, recovery } = view;
  const [selected, select] = useState("");
  const [chosen, choose] = useState<Tool>("files");
  // Unsaved text stays in the pane of its workspace.
  const [visited, visit] = useState<string[]>([]);
  const [error, report] = useState("");
  const spaces = shared?.workspaces ?? [];
  const space = spaces.find(row => row.id === selected) ?? spaces[0];
  if (!shared || !space) return <p id="workspace-empty">Share a project on the computer to see its files here.</p>;
  const tools: Tool[] = ["files", ...(space.git ? ["changes" as const] : []),
    ...(shared.execution?.terminal || shared.execution?.tasks.length ? ["runs" as const] : [])];
  const tool = tools.includes(chosen) ? chosen : "files";
  const open = [...new Set([...visited.filter(id => spaces.some(row => row.id === id)), space.id])];
  return <div id="companion-workspaces" className="grid min-w-0 content-start gap-3">
    {recovery.map(({ operation, action, status }) => {
      const waiting = status === "pending" || status === "checking";
      const unknown = !waiting && status !== "completed" && status !== "rejected";
      return <div id={"recovery-" + operation} key={operation} className="grid min-w-0 gap-2 border-y border-[var(--line)] py-2">
        <p id={"recovery-status-" + operation} role="status">
          Earlier {action} request · {status}{unknown && ". Check the workspace before you try again."}
        </p>
        <div id={"recovery-actions-" + operation} className="flex flex-wrap gap-2">
          {status !== "completed" && status !== "rejected" && <button id={"recovery-check-" + operation} type="button"
            disabled={!session?.online} onClick={() => void session?.client.reconcile()}>Check again</button>}
          {!waiting && <button id={"recovery-done-" + operation} type="button"
            onClick={() => report(session?.client.acknowledge(operation) ? "" : "Allow this website to store data, then dismiss this.")}>
            {unknown ? "I checked it" : "Dismiss"}</button>}
        </div>
      </div>;
    })}
    {error && <p id="workspace-error" role="alert">{error}</p>}
    <select id="workspace-select" aria-label="Workspace" value={space.id} onChange={event => { visit(open); select(event.target.value); }}>
      {spaces.map(row => <option id={"workspace-option-" + row.id} key={row.id} value={row.id}>
        {folder(shared.projects[row.main]) + " / " + row.name}
      </option>)}
    </select>
    {tools.length > 1 && <div id="workspace-tools" className="flex flex-wrap gap-2">
      {tools.map(id => <button id={"workspace-tool-" + id} key={id} type="button" aria-pressed={tool === id}
        onClick={() => choose(id)}>{labels[id]}</button>)}
    </div>}
    {session && open.map(id => {
      const row = spaces.find(row => row.id === id)!;
      const visible = id === space.id && tool !== "runs";
      return <div id={"workspace-" + id} key={id} className="min-w-0" hidden={!visible}>
        <WorkspaceFiles host={owner} session={session} workspace={id} visible={visible} changes={tool === "changes"}
          conditional={shared.refreshFile} outline={shared.outline} language={shared.language} writable={!!row.writable}
          review={row.managed && !!shared.git && Object.values(shared.git).some(Boolean)}/>
      </div>;
    })}
    {session && tool === "runs" && <HostRuns key={space.id} session={session} workspace={space.id} terminal={!!shared.execution?.terminal}/>}
  </div>;
}
