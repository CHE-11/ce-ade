/** The button that opens a chat row in place. Rows keep their ID when they move to another list. */
export const cardRowId = (key: string) => `dashboard-chat-${key}`;

/** Shows a chat's row and puts the keyboard on it. */
export function focusCard(key: string) {
  const toggle = document.getElementById(`${cardRowId(key)}-toggle`);
  if (!toggle) return false;
  toggle.focus({ preventScroll: true });
  toggle.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * Remembers the row around an element before an action that can move or remove it. The returned function puts the keyboard
 * back on that row, or on the closest one left, unless the user has already gone somewhere else.
 */
export function holdFocus(fromId: string) {
  const from = document.getElementById(fromId);
  const row = from?.closest<HTMLElement>("[data-card]");
  const held = Boolean(from?.contains(document.activeElement));
  if (!row || !held) return () => undefined;
  const list = [...(row.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-card]") ?? [])];
  const at = list.indexOf(row);
  const keys = [row, ...list.slice(at + 1), ...list.slice(0, at).reverse()].flatMap((item) => item.dataset.card ?? []);
  const title = row.closest("section")?.querySelector<HTMLElement>("h2");
  // The list changes on the next render, and React may need a second one to move the row.
  return () => void window.setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && !active.closest("[disabled]")) return;
    if (!keys.some((key) => focusCard(key)) && title?.isConnected) title.focus({ preventScroll: true });
  }, 60);
}
