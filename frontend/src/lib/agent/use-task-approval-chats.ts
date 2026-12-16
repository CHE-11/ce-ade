import { useShallow } from "zustand/react/shallow";
import { activityKey } from "../agent-activity";
import { permissionForSession } from "../agent-permissions";
import { useAgents } from "../stores/agents";

export function useTaskApprovalChats() {
  return useAgents(useShallow(state => {
    const keys = new Set<string>();
    const unresolved: typeof state.pendingPermissions = {};
    for (const request of Object.values(state.pendingPermissions)) {
      if (request.source !== "task") continue;
      const { project, agent, session } = request;
      if (project && agent && session) keys.add(activityKey(project, agent, session));
      else unresolved[request.requestId] = request;
    }
    if (state.project && Object.keys(unresolved).length) {
      for (const { agent, name, running, items } of Object.values(state.states)) {
        if (permissionForSession(unresolved, {
          project: state.project, agent, sessionName: name, turnId: running?.turnId ?? null, active: state.active, items,
        })) keys.add(activityKey(state.project, agent, name));
      }
    }
    return [...keys];
  }));
}
