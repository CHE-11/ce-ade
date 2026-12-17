import { useShallow } from "zustand/react/shallow";
import { activityKey } from "../agent-activity";
import { useAgents } from "../stores/agents";

const empty: readonly string[] = [];

/** The store has verified ownership, including for background projects. */
export function useQuestionChats() {
  return useAgents(useShallow((state): readonly string[] => {
    const requests = Object.values(state.pendingQuestions);
    if (!requests.length) return empty;
    const keys = new Set<string>();
    for (const { project, agent, session } of requests) {
      if (project && agent && session) keys.add(activityKey(project, agent, session));
    }
    return [...keys];
  }));
}
