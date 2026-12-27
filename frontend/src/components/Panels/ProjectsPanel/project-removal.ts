import type { RunningAgentTurn } from "../../../../../types/agents";
import { projectKey, projectOwner } from "../../../lib/paths";
import { useAgents } from "../../../lib/stores/agents";
import { useProjects } from "../../../lib/stores/projects";
import type { AgentChats } from "./useProjectChats";

export function needsRemovalConfirmation(
  ids: string[],
  turns: Record<string, RunningAgentTurn>,
  chats: Record<string, { agents: AgentChats[] }>,
) {
  const { projects, allProjectsPath } = useProjects.getState();
  const paths = projects.filter(project => ids.includes(project.id)).map(project => project.path);
  // Removing the second-to-last project also closes the All Projects workspace.
  if (allProjectsPath && projects.length >= 2 && projects.length - paths.length < 2) paths.push(allProjectsPath);

  const store = useAgents.getState();
  return paths.some(path => {
    if (Object.values(store.projectSessions(path) ?? {}).some(chat => chat.running)) return true;
    const prefix = projectOwner(path) + "\0";
    if (Object.keys(store.activity).some(key => key.startsWith(prefix) && store.activity[key].activity.kind === "running")) return true;
    return Object.entries(turns).some(([key, turn]) => {
      if (!key.startsWith(prefix) || store.activity[key]) return false;
      // A daemon turn can outlive its window, but a reused chat name can refer to a different record.
      const agent = chats[projectKey(path)]?.agents.find(item => item.name === turn.agent);
      const session = agent?.sessions.find(item => item.name === turn.session);
      return !session || session.recordId === turn.recordId;
    });
  });
}
