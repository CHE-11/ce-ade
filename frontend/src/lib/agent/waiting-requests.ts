import { useAgents } from "../stores/agents";

type Pending = { pendingPermissions: Record<string, unknown>; pendingQuestions: Record<string, unknown> };

/** When this window first saw each approval and question. The requests carry no time of their own. */
const seen = new Map<string, number>();

export function trackWaiting({ pendingPermissions, pendingQuestions }: Pending, now = Date.now()) {
  for (const id of seen.keys()) if (!(id in pendingPermissions) && !(id in pendingQuestions)) seen.delete(id);
  for (const requests of [pendingPermissions, pendingQuestions]) {
    for (const id of Object.keys(requests)) if (!seen.has(id)) seen.set(id, now);
  }
}

export function waitingSince(requestId: string) {
  return seen.get(requestId) ?? null;
}

// The top bar badge loads this module at startup, so a request is timed even when the Dashboard opens later.
let last: Pending | undefined;
function update(state: Pending) {
  if (last && last.pendingPermissions === state.pendingPermissions && last.pendingQuestions === state.pendingQuestions) return;
  last = { pendingPermissions: state.pendingPermissions, pendingQuestions: state.pendingQuestions };
  trackWaiting(last);
}
useAgents.subscribe(update);
update(useAgents.getState());

/** Approvals and questions waiting in any project. */
export function useWaitingCount() {
  return useAgents(state => Object.keys(state.pendingPermissions).length + Object.keys(state.pendingQuestions).length);
}
