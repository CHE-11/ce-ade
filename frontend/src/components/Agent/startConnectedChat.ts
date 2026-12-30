import { useAgents, sessionKey } from "@/lib/stores/agents";
import { useEditor } from "@/lib/stores/editor";
import type { TreeNode } from "../../../../types/git";
import { discoverRepos, projectGitAccess } from "@/lib/git-client";
import { ownerKey } from "@/lib/remote/protocol";
import type { Device } from "@/lib/remote/exchange";
import { exchange, selectComputer, requestComputerSync } from "@/lib/stores/remote-computers";
import { openNewAgentChat } from "@/lib/reuse-editor-tab";

async function hasRepository(project: string) {
  if (await projectGitAccess(project)==="withRemote") return true;
  const pending: TreeNode[] = [...(await discoverRepos(project)).children];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === "repo" && await projectGitAccess(node.path)==="withRemote") return true;
    pending.push(...node.children);
  }
  return false;
}

export async function startConnectedChat(device:Device, sync?: "clone" | "pull" | "status" | "fresh") {
  const {project,active}=useAgents.getState();
  if (!project) throw Error("Open a project first.");
  if (sync && !await hasRepository(project)) throw Error("Open a project containing a Git repository with a remote first.");
  if (project!==useAgents.getState().project || !exchange.links.has(device.id)) return;
  const id=openNewAgentChat(active.agent);
  const tab=useEditor.getState().tabs[id??""];
  if (tab?.kind!=="agent") throw Error("Open a chat and choose this computer.");
  const record=useAgents.getState().states[sessionKey(tab.agent,tab.session)]?.recordId;
  const owner = ownerKey(project,tab.agent,tab.session,record);
  if (sync) requestComputerSync(owner,device.id,sync);
  selectComputer(owner,device.id,project);
}
