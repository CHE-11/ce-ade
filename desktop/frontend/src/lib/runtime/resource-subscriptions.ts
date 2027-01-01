// Share one source listener across visible panes. Compare only keys with
// consumers, independent of the number of background sessions.
export function resourceSubscriptions<T>(
  subscribe: (changed: (next: Record<string, T>, previous: Record<string, T>, changedKey?: string) => void) => () => void,
) {
  const groups = new Map<string, Set<() => void>>();
  let stop: (() => void) | undefined;
  return (key: string, listener: () => void) => {
    const listeners = groups.get(key) ?? new Set<() => void>();
    groups.set(key, listeners);
    listeners.add(listener);
    stop ??= subscribe((next, previous, changedKey) => {
      if (next === previous) return;
      if (changedKey !== undefined) {
        if (next[changedKey] !== previous[changedKey]) groups.get(changedKey)?.forEach(notify => notify());
        return;
      }
      for (const [id, group] of groups) {
        if (next[id] !== previous[id]) group.forEach(notify => notify());
      }
    });
    return () => {
      if (!listeners.delete(listener)) return;
      if (!listeners.size) groups.delete(key);
      if (!groups.size) {
        stop?.();
        stop = undefined;
      }
    };
  };
}
