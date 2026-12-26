export type ChatRef = { agent: string; session: string };

type GroupTabLike = {
  kind: string;
  agent?: string;
  session?: string;
  pinned?: boolean;
};

/**
 * Returns the tab-strip index where an unopened chat should be inserted so it
 * matches its position in `treeChats`. Returns `undefined` when the group has
 * no open agent tabs from `treeChats` or `target` is not in `treeChats`.
 */
export function chatTabInsertIndex(
  treeChats: readonly ChatRef[],
  target: ChatRef,
  groupTabs: readonly GroupTabLike[],
): number | undefined {
  const targetIndex = treeChats.findIndex(
    (chat) => chat.agent === target.agent && chat.session === target.session,
  );
  if (targetIndex < 0) return undefined;

  const treePositions = new Map<string, number>();
  for (let i = 0; i < treeChats.length; i++) {
    const key = `${treeChats[i].agent}\0${treeChats[i].session}`;
    if (!treePositions.has(key)) treePositions.set(key, i);
  }

  let pinnedCount = 0;
  let bestPredTree = -1;
  let bestPredTab = -1;
  let bestSuccTree = Infinity;
  let bestSuccTab = -1;

  for (let i = 0; i < groupTabs.length; i++) {
    const tab = groupTabs[i];
    if (tab.pinned) pinnedCount++;
    if (tab.kind !== "agent" || !tab.agent || !tab.session) continue;
    const pos = treePositions.get(`${tab.agent}\0${tab.session}`);
    if (pos === undefined) continue;
    if (pos < targetIndex && pos > bestPredTree) {
      bestPredTree = pos;
      bestPredTab = i;
    } else if (pos > targetIndex && pos < bestSuccTree) {
      bestSuccTree = pos;
      bestSuccTab = i;
    }
  }

  if (bestPredTab >= 0) return Math.max(pinnedCount, bestPredTab + 1);
  if (bestSuccTab >= 0) return Math.max(pinnedCount, bestSuccTab);
  return undefined;
}
