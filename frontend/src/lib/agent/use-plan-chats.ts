import { useShallow } from "zustand/react/shallow";
import { useAgents } from "../stores/agents";
import { projectOwners } from "../paths";

/** A draft needs review only once the chat has finished its queued work. */
export function usePlanChats() {
  return useAgents(useShallow(state => {
    const waiting: string[] = [];
    for (const key of state.activePlanKeys) {
      const [owner, agent, session] = key.split("\0");
      const project = Array.from(projectOwners).find(([, id]) => id === owner)?.[0] ?? owner;
      if (state.activity[key]?.activity.kind !== "running" && !state.hasChatWork(project, agent, session)) {
        waiting.push(key);
      }
    }
    return waiting;
  }));
}
