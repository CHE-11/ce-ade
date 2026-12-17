import type { SwarmSnapshot } from "../../../types/git";

export type DraftChoices = Record<string, { selected?: boolean; feedback?: string }>;

export function reviewRows(workers: SwarmSnapshot["workers"], choices?: DraftChoices) {
  return workers.flatMap((owner, index) => {
    const reviewer = workers.find(r => r.reviewFor === index && r.attempt === owner.attempt);
    // Older history has one draft directly on the worker.
    const files = owner.drafts?.map(draft => ({
      ...owner, id:draft.id, task:{...owner.task, file:draft.file}, draft,
    })) ?? (owner.draft && owner.task.file ? [owner] : []);
    return files.map(worker => {
      const choice = choices?.[worker.id];
      const included = worker.draft?.status === "proposed" && !!choice?.selected;
      return { worker, index, reviewer, choice, included };
    });
  });
}

/** Keep a multi-file assignment together if any proposed file has unsaved edits. */
export function writableDrafts(workers: SwarmSnapshot["workers"], dirty: (file: string) => boolean) {
  return workers.flatMap(worker => {
    const proposals = worker.drafts?.filter(d => d.status === "proposed") ?? [];
    if (worker.state !== "done" || proposals.some(d => dirty(d.file))) return [];
    return proposals.map(d => d.id);
  });
}
