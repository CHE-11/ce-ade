import type { ChatCheckout } from "../../../types/git";

const COLORS = 12; // --tree-folder-0 to --tree-folder-11

/** `color` belongs to one worktree. Without it, the chat works in the project's own folder. */
export type CheckoutMark = { label: string; color?: string };

/** A color for each worktree of a project. Few worktrees get hues that lie far apart. */
export function worktreeColors(roots: Iterable<string>) {
  const sorted = [...new Set(roots)].sort();
  const gap = sorted.length < 2 ? 1 : Math.max(1, Math.floor(((COLORS - 1) / (sorted.length - 1) + 1) / 2));
  const used: number[] = [];
  return new Map(sorted.map(root => {
    let start = 0;
    for (let i = 0; i < root.length; i++) start = (start * 31 + root.charCodeAt(i)) >>> 0;
    start %= COLORS;
    let slot = start;
    for (let step = 0; step < COLORS; step++) {
      const next = (start + step) % COLORS;
      if (used.every(other => Math.min((next - other + COLORS) % COLORS, (other - next + COLORS) % COLORS) >= gap)) {
        slot = next;
        break;
      }
    }
    used.push(slot);
    return [root, `var(--tree-folder-${slot})`] as const;
  }));
}

/** Which worktree and branch each chat of one project uses. Chats in the project's own folder
 * are only marked when another chat works somewhere else. */
export function checkoutMarks(chats: { key: string; checkout?: ChatCheckout }[]) {
  const colors = worktreeColors(chats.flatMap(({ checkout }) => checkout?.worktree ? [checkout.root] : []));
  const spread = new Set(chats.flatMap(({ checkout }) => checkout ? [checkout.root] : [])).size > 1;
  const marks = new Map<string, CheckoutMark>();
  for (const { key, checkout } of chats) {
    if (!checkout) continue;
    const { root, worktree, branch } = checkout;
    const names = [worktree && `Worktree: ${worktree}`, branch && `Branch: ${branch}`].filter(Boolean).join("\n");
    if (worktree) marks.set(key, { label: names, color: colors.get(root) });
    else if (spread) marks.set(key, { label: `Project folder\n${names}`.trim() });
  }
  return marks;
}
