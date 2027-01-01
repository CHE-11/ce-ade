import type { ProviderUsage, QuotaWindow } from "../../../types/git";
import type { Session } from "../../../../companion/src/lib/daemon";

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

export type PickerLimit = { disabled: boolean; note: string; detail: string };
type Model = { id: string; name?: string };

// Provider-specific bucket IDs are more reliable than translated window labels.
// An unknown model bucket must not block the entire account.
function scopeOf(agent: string, row: QuotaWindow) {
  if (agent === "claude") return row.id.match(/^(?:seven_day_|model-)(.+)$/)?.[1];
  if (agent === "codex") {
    const id = row.id.replace(/-(primary|secondary)$/, "");
    if (id !== "codex") return id.replace(/^codex-/, "");
  }
  if (agent === "antigravity") {
    const group = row.label.split(" · ")[0];
    if (group !== "Models") return group;
  }
}

function matchesScope(scope: string, model: Model) {
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const tokens = ` ${normalize(model.id)} ${normalize(model.name ?? "")} `;
  return scope.split(/\s+and\s+|[,/&+]/i).some(group => {
    const key = normalize(group).replace(/ models?$/, "");
    return key && (tokens.includes(` ${key} `) || (key.includes("spark") && tokens.includes(" spark ")));
  });
}

/** Evaluate the raw windows, not the rounded percentages shown by the Usage panel. */
export function pickerLimits(agent: string, reading: Reading | undefined, models: readonly Model[], now = Date.now()) {
  const data = reading?.data;
  if (!data || reading?.stale || data.status !== "ok" || !Number.isFinite(data.measuredAt)
    || Math.abs(now - data.measuredAt) > interval) return;
  const active = data.windows.filter(w => !w.unlimited && (w.resetsAt == null || w.resetsAt > now));
  const isExtra = (w: QuotaWindow) => w.id === "extra" || w.id === "pay-as-you-go";
  const percent = (w: QuotaWindow) => w.usedPercent ?? (w.used != null && w.limit != null && w.limit > 0 ? 100 * w.used / w.limit : NaN);
  const limits = active.filter(w => !isExtra(w) && !(agent === "copilot" && /completion/i.test(w.id)) && percent(w) >= 100)
    .map(row => ({ row, scope: scopeOf(agent, row) }));
  if (!limits.length) return;
  const credits = data.credits === "Unlimited" || Number(data.credits) > 0;
  const paid = data.source === "Tokscale quota report" ? credits
    : data.paidOverage ?? (active.some(w => isExtra(w) && percent(w) < 100) || credits);
  const reset = (w: QuotaWindow) => w.resetsAt ?? Infinity;
  const blocking = (model?: Model) => limits.filter(l => !l.scope || (model && matchesScope(l.scope, model)))
    .map(l => l.row).sort((a, b) => reset(b) - reset(a));
  function describe(rows: QuotaWindow[]): PickerLimit | undefined {
    const last = rows[0];
    if (!last) return;
    const detail = rows.map(w => w.label + (w.resetsAt ? ` · resets ${new Date(w.resetsAt).toLocaleString()}` : " reached")).join("\n");
    const label = last.label.replace(/^[^·]+ · (?=\d+-hour|Weekly|Monthly|Daily)/, "").replace(/ · .+$/, "");
    const note = paid ? "Using Paid Overage" : label + (last.resetsAt ? ` · ${countdown(last.resetsAt - now)}` : " reached");
    return { disabled: !paid, note, detail: paid ? note + "\n" + detail : detail };
  }
  // One usable model keeps a provider selectable. If all are blocked, the first model
  // to recover determines when the provider becomes usable again.
  const account = describe(blocking());
  if (limits.every(limit => !limit.scope)) return { provider: account, model: (_id: string) => account };
  const groups = new Map(models.map(model => [model.id, blocking(model)]));
  const rows = [...groups.values()];
  const provider = rows.length && rows.every(group => group.length)
    ? describe(rows.sort((a, b) => reset(a[0]) - reset(b[0]))[0]) : account;
  const statuses = new Map<string, PickerLimit | undefined>();
  return {
    provider,
    model(id: string) {
      if (!id) return provider;
      if (!statuses.has(id)) statuses.set(id, describe(groups.get(id) ?? blocking({ id })));
      return statuses.get(id);
    },
  };
}

// Sessions change on reconnect. Never let a late reply, or a local turn, update another Agent.
const remoteStores = new WeakMap<Session, ReturnType<typeof createUsageStore>>();
export function remoteUsageStore(session: Session) {
  const existing = remoteStores.get(session);
  if (existing) return existing;
  const store = createUsageStore(async provider => {
    const { measuredAt, exhausted, paidOverage } = await session.client.call("pickerQuota", { provider });
    return {
      source: "Agent", status: "ok", measuredAt, paidOverage, plan: null, credits: null, todayTokens: null, recentTokens: null,
      windows: exhausted.map(({ id, label, resetsAt, resetDate }) => {
        const date = resetDate ? Date.parse(resetDate) : NaN;
        return { id, label, resetsAt: resetsAt ?? (Number.isFinite(date) ? date : null), usedPercent: 100,
          used: null, limit: null, unit: null, windowMinutes: null, unlimited: false };
      }),
    };
  }, true);
  remoteStores.set(session, store);
  return store;
}

// One queue per source. A removed provider's pending result must never replace a new entry.
export function createUsageStore(fetchUsage: (name: string, localSessions: boolean) => Promise<ProviderUsage>, remote = false) {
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
    // Leave room for model discovery and file requests on the Agent's bounded worker pool.
    while (running < (remote ? 1 : 3) && pending.size) {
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
        if (!remote) window.addEventListener("ce-ade:usage-changed", changed);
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
