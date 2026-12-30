export type TerminalSessionHandle = {
  dispose: () => void;
  adopt: (binding: unknown) => void;
};

type ManagedSession = {
  session: TerminalSessionHandle;
  adopted: boolean;
  pendingTimer: number | null;
};

const live = new Map<string, ManagedSession>();
const pending = new Map<string, ManagedSession>();

const HANDOFF_EXPIRE_MS = 2000;

function clearTimer(entry: ManagedSession) {
  if (entry.pendingTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(entry.pendingTimer);
  }
  entry.pendingTimer = null;
}

function scheduleExpiry(key: string, entry: ManagedSession, delayMs: number) {
  if (typeof window === "undefined" || typeof window.setTimeout !== "function") return;
  clearTimer(entry);
  entry.pendingTimer = window.setTimeout(() => {
    if (pending.get(key) !== entry) return;
    pending.delete(key);
    entry.session.dispose();
  }, delayMs);
}

/** Explicit closure also ends a session between views, before its handoff expires. */
export function closeTerminalSession(key: string) {
  for (const sessions of [live, pending]) {
    const entry = sessions.get(key);
    if (!entry) continue;
    sessions.delete(key);
    clearTimer(entry);
    entry.session.dispose();
  }
}

/** Registers the active TerminalView session for `key`. */
export function registerTerminalSession(key: string, session: TerminalSessionHandle, adopted: boolean) {
  const existing = live.get(key);
  if (existing && existing.session !== session) {
    live.delete(key);
    existing.session.dispose();
  }
  live.set(key, { session, adopted, pendingTimer: null });
}

/** Marks a live (or already-pending) terminal session to transfer to `toKey` without closing its PTY. */
export function handoffTerminalSession(fromKey: string, toKey: string): boolean {
  const fromLive = live.get(fromKey);
  if (fromLive) {
    live.delete(fromKey);
    const stale = pending.get(toKey);
    if (stale && stale !== fromLive) {
      clearTimer(stale);
      pending.delete(toKey);
      stale.session.dispose();
    }
    fromLive.adopted = true;
    scheduleExpiry(toKey, fromLive, HANDOFF_EXPIRE_MS);
    pending.set(toKey, fromLive);
    return true;
  }
  const fromPending = pending.get(fromKey);
  if (fromPending) {
    if (fromKey === toKey) return true;
    pending.delete(fromKey);
    clearTimer(fromPending);
    const stale = pending.get(toKey);
    if (stale && stale !== fromPending) {
      clearTimer(stale);
      pending.delete(toKey);
      stale.session.dispose();
    }
    scheduleExpiry(toKey, fromPending, HANDOFF_EXPIRE_MS);
    pending.set(toKey, fromPending);
    return true;
  }
  return false;
}

/** Claims a handed-off session for `key` if one is waiting. */
export function claimTerminalSession(key: string): TerminalSessionHandle | null {
  const entry = pending.get(key);
  if (!entry) return null;
  pending.delete(key);
  clearTimer(entry);
  live.set(key, entry);
  return entry.session;
}

/**
 * Releases a TerminalView's session on unmount.
 * Handed-off sessions stay alive for the receiving view; StrictMode remounts of an
 * adopted session stay pending until the next tick when `stillInStore` is true.
 */
export function releaseTerminalSession(key: string, session: TerminalSessionHandle, stillInStore: boolean) {
  const entry = live.get(key);
  if (!entry || entry.session !== session) return;
  live.delete(key);
  if (entry.adopted && stillInStore && typeof window !== "undefined" && typeof window.setTimeout === "function") {
    scheduleExpiry(key, entry, 0);
    pending.set(key, entry);
    return;
  }
  session.dispose();
}
