/**
 * Removes what this device kept for one computer: file drafts, unfinished changes, list and view
 * state and its notification preference. Each key begins with the computer's owner ID.
 */
export function forgetComputerData(storage: Storage, owner: string) {
  const prefixes = [
    "ce-ade.draft.v1." + JSON.stringify([owner]).slice(0, -1) + ",",
    "ce-ade.pending." + owner + ".",
    "companion.list." + owner + ".",
  ];
  const exact = ["companion.views." + owner, "companion.seen." + owner, "relay.push." + owner];
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && (exact.includes(key) || prefixes.some(prefix => key.startsWith(prefix)))) keys.push(key);
  }
  for (const key of keys) {
    try { storage.removeItem(key); } catch { /* Keep removing the others. */ }
  }
}
