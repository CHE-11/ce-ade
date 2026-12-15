import { useShallow } from "zustand/react/shallow";
import { activityKey } from "../agent-activity";
import { questionForSession } from "../agent-questions";
import { useAgents } from "../stores/agents";

const empty: readonly string[] = [];

/** Include background projects and use AgentChat's routing for ambiguous live turns. */
export function useQuestionChats() {
  return useAgents(useShallow((state): readonly string[] => {
    const requests = Object.values(state.pendingQuestions);
    if (!requests.length) return empty;
    const keys = new Set<string>();
    for (const { project, agent, session } of requests) {
      if (project && agent && session) keys.add(activityKey(project, agent, session));
    }
    if (state.project) {
      for (const { agent, name, running, items } of Object.values(state.states)) {
        if (running && questionForSession(state.pendingQuestions, {
          project: state.project, agent, sessionName: name, turnId: running.turnId, active: state.active, items,
        })) keys.add(activityKey(state.project, agent, name));
      }
    }
    return [...keys];
  }));
}
