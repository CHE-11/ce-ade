import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { Catalog, Session } from "../../../../../companion/src/lib/daemon";
import { advertisedModelsFor, builtinAgentLabel } from "../../lib/agent-models";
import { pickerLimits, remoteUsageStore, supported } from "../../lib/provider-usage";
import { usageStore } from "../../lib/provider-usage-store";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { toastWarning } from "../../lib/stores/toasts";

type Remote = { session?: Session; catalog?: Catalog };
type Limits = NonNullable<ReturnType<typeof pickerLimits>>;
type Choices = ReadonlyMap<string, Limits>;
const empty: Choices = new Map();
export const QuotaContext = createContext(empty);
export const useQuotas = () => useContext(QuotaContext);

export function warnOnSend(quotas: Choices, agent: string, model: string) {
  const status = quotas.get(agent)?.model(model);
  if (!status) return;
  toastWarning(status.disabled ? `${status.note}. The provider may reject this message.` : "Using Paid Overage",
    [builtinAgentLabel(agent), model].filter(Boolean).join(" · "));
}

export function useComposerQuotas(providers: string[], remote?: Remote) {
  const session = remote?.session;
  const catalog = remote?.catalog;
  const store = !remote ? usageStore : session?.online && catalog?.pickerQuota ? remoteUsageStore(session) : undefined;
  const advertised = useAgentCatalog(state => remote ? null : state.advertised);
  const membership = JSON.stringify(providers.filter(name => supported.has(name) && (!remote || catalog?.providers.includes(name))));
  const names = useMemo<string[]>(() => JSON.parse(membership), [membership]);
  useEffect(() => {
    if (!store || !names.length) return;
    const stop = store.watch(names);
    // Consecutive tabs can share the same probes. Let the replacement subscribe
    // before dropping the last viewer and clearing its fresh readings.
    return () => queueMicrotask(stop);
  }, [store, names]);
  const readings = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.snapshot ?? noReadings);

  // A remote turn doesn't fire the local usage-changed event. Compare by chat ID,
  // not list order, and don't treat a page change or reconnect as a completed turn.
  const previous = useRef<Remote | undefined>(undefined);
  useEffect(() => {
    const last = previous.current;
    previous.current = { session, catalog };
    if (!store || !session || !catalog || last?.session !== session) return;
    const finished = new Set<string>();
    for (const chat of last.catalog?.chats ?? []) {
      if (!chat.running) continue;
      const next = catalog.chats.find(row => row.id === chat.id);
      if (next && (!next.running || next.turn !== chat.turn)) finished.add(chat.provider);
    }
    for (const name of finished) if (names.includes(name)) store.refresh(name, true);
  }, [session, catalog, store, names]);

  const [tick, update] = useReducer(n => n + 1, 0);
  const choices = useMemo(() => {
    const result = new Map<string, Limits>();
    for (const agent of names) {
      const reading = readings?.get(agent);
      if (!reading?.data?.windows.length) continue;
      const models = catalog ? (catalog.models?.[agent] ?? []).map(id => ({ id, name: catalog.modelNames?.[agent]?.[id] }))
        : advertisedModelsFor(advertised ?? [], agent) ?? [];
      const limits = pickerLimits(agent, reading, models);
      if (!limits) continue;
      const fallback = catalog?.defaultModels?.[agent] ?? (models.length === 1 ? models[0].id : "");
      result.set(agent, { provider: limits.provider, model: id => limits.model(id || fallback) });
    }
    return result.size ? result : empty;
  }, [names, readings, catalog, advertised, tick]);
  useEffect(() => {
    if (!choices.size) return;
    const timer = setInterval(update, 30_000);
    return () => clearInterval(timer);
  }, [choices.size]);
  return choices;
}

const noSubscription = () => () => {};
const noReadings = () => undefined;

export function ComposerQuotas({ providers, remote, children }: { providers: string[]; remote?: Remote; children: ReactNode }) {
  const choices = useComposerQuotas(providers, remote);
  return <QuotaContext.Provider value={choices}>{children}</QuotaContext.Provider>;
}
