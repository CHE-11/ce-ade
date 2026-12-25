import type { ProviderUsage, QuotaWindow } from "../../../types/git";

export type Reading = { data?: ProviderUsage; loading: boolean; stale?: boolean; checked?: number };
const interval = 300_000;
export const supported = new Set(["codex", "claude", "copilot", "antigravity", "grok-build"]);

export function countdown(ms: number) {
  if (ms <= 0) return "Reset due";
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + "d " + hours % 24 + "h";
  return (hours ? hours + "h " : "") + minutes % 60 + "m";
}

export function meter(row: QuotaWindow, remaining: boolean) {
  const percent = row.usedPercent;
  const count = remaining && row.limit != null && row.used != null ? Math.max(0, row.limit - row.used) : row.used;
  const value = percent == null ? null : remaining ? Math.max(0, 100 - percent) : percent;
  const format = (n: number) => row.unit === "USD" ? n.toLocaleString(undefined, { style: "currency", currency: "USD" }) : n.toLocaleString();
  const amount = count != null && (!remaining || row.limit != null)
    ? format(count) + (row.limit == null ? "" : " / " + format(row.limit)) : "";
  return { value, text: row.unlimited ? "Unlimited" :
    [amount, value == null ? "" : Number(value.toFixed(1)) + "%"].filter(Boolean).join(" · ") || "Unavailable" };
}

// One queue per webview. A removed provider's pending result must never replace a new entry.
export function createUsageStore(fetchUsage: (name: string, localSessions: boolean) => Promise<ProviderUsage>) {
  let localSessions = false;
  let readings = new Map<string, Reading>();
  const listeners = new Set<() => void>();
  const viewers = new Map<symbol, readonly string[]>();
  const pending = new Map<string, Reading>();
  const dirty = new Set<string>();
  let running = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  function publish() {
    readings = new Map(readings);
    listeners.forEach(listener => listener());
  }
  function visible(name: string) {
    return Array.from(viewers.values()).some(names => names.includes(name));
  }
  function pump() {
    while (running < 3 && pending.size) {
      const [name, entry] = pending.entries().next().value!;
      pending.delete(name);
      if (!visible(name)) continue;
      running++;
      void fetchUsage(name, localSessions).then(data => {
        if (readings.get(name) !== entry) return;
        if (data.status === "failed" && entry.data?.status === "ok") entry.stale = true;
        else { entry.data = data; entry.stale = false; }
      }).catch(() => { entry.stale = true; }).finally(() => {
        running--;
        if (readings.get(name) === entry) {
          readings.set(name, { ...entry, loading: false, checked: Date.now() });
          publish();
          if (dirty.has(name)) refresh(name);
        }
        pump();
      });
    }
  }
  function refresh(name: string, afterTurn = false) {
    if (!supported.has(name)) return;
    const old = readings.get(name);
    if (!visible(name) || old?.loading) {
      if (afterTurn) dirty.add(name);
      return;
    }
    dirty.delete(name);
    const entry = { ...old, loading: true };
    readings.set(name, entry);
    pending.set(name, entry);
    publish();
    pump();
  }
  function tick() {
    const now = Date.now();
    for (const names of viewers.values()) for (const name of names) {
      const old = readings.get(name);
      const checked = old?.checked ?? 0;
      const expired = old?.data?.windows.some(w => w.resetsAt != null && w.resetsAt > checked && w.resetsAt <= now);
      const newDay = old?.data?.todayTokens != null && new Date(checked).toDateString() !== new Date(now).toDateString();
      const cacheExpired = !old?.stale && old?.data?.source === "Tokscale quota report" && now - old.data.measuredAt > interval;
      if (!old || dirty.has(name) || now - checked >= interval || expired || newDay || cacheExpired) refresh(name);
    }
  }
  function changed(event: Event) {
    const name = (event as CustomEvent<string>).detail;
    if (visible(name)) refresh(name, true);
  }
  return {
    refresh,
    snapshot: () => readings,
    localSessions: () => localSessions,
    setLocalSessions(enabled: boolean) {
      if (localSessions === enabled) return;
      localSessions = enabled;
      // Invalidate in-flight observations before changing the source selection.
      for (const name of readings.keys()) {
        if (name === "codex") continue;
        readings.delete(name);
        pending.delete(name);
        dirty.delete(name);
      }
      publish();
      tick();
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    watch(names: readonly string[]) {
      const key = Symbol();
      viewers.set(key, names);
      if (viewers.size === 1) {
        timer = setInterval(tick, 15_000);
        window.addEventListener("ce-ade:usage-changed", changed);
      }
      tick();
      return () => {
        viewers.delete(key);
        for (const name of names) if (!visible(name)) {
          pending.delete(name);
          dirty.delete(name);
          readings.delete(name);
        }
        if (!viewers.size) {
          clearInterval(timer);
          window.removeEventListener("ce-ade:usage-changed", changed);
        }
        publish();
      };
    },
  };
}
