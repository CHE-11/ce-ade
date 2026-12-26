import { Gauge, RefreshCw } from "lucide-react";
import { memo, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { BUILTIN_AGENTS, builtinAgentLabel, runtimeAgents, selectableAgents } from "../../../lib/agent-models";
import { cn } from "../../../lib/cn";
import { providerUsage } from "../../../lib/git-client";
import { createUsageStore, supported } from "../../../lib/provider-usage";
import { useAgents } from "../../../lib/stores/agents";
import { useSettings } from "../../../lib/stores/settings";
import { reportedTokens } from "../../../lib/local-provider-usage";
import { LocalUsageView, useLocalTurns } from "./LocalUsageView";
import { ProviderUsageRow } from "./ProviderUsageRow";

const store = createUsageStore(providerUsage);
// These run other providers' models and have no account limits of their own.
const unlisted = new Set(["opencode", "pi"]);

export const AIUsagePanel = memo(function AIUsagePanel({ visible, instance, settings }: { visible: boolean; instance: string; settings: () => void }) {
  const id = "ai-usage-" + instance;
  const ready = useSettings(state => state.settings !== null);
  const builtin = useAgents(state => state.runtime?.builtinAgents);
  const { customAgents, chatRuntime, enabledAgents, agentOrder } = useSettings(state => state.agents);
  const names = useMemo(() => {
    if (!ready) return [];
    const known = builtin?.length ? builtin : BUILTIN_AGENTS;
    return selectableAgents(runtimeAgents([...known, ...customAgents.map(a => a.name.trim().toLowerCase()).filter(Boolean)], chatRuntime),
      enabledAgents, agentOrder).filter(name => !unlisted.has(name));
  }, [ready, builtin, customAgents, chatRuntime, enabledAgents, agentOrder]);
  // A new display order should not invalidate the same accounts or restart their probes.
  const membership = JSON.stringify([...names].sort());
  const label = (name: string) => customAgents.find(a => a.name.trim().toLowerCase() === name)?.label || builtinAgentLabel(name);
  const [remaining, setRemaining] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [awake, setAwake] = useState(!document.hidden);
  const localSessions = useSyncExternalStore(store.subscribe, store.localSessions);
  const readings = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => {
    const change = () => setAwake(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    if (!visible || !awake) return;
    const stop = store.watch(JSON.parse(membership));
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => { stop(); window.clearInterval(timer); };
  }, [visible, awake, membership]);
  const day = new Date(now).toDateString();
  const week = useLocalTurns(names, "Last 7 days", day, visible && awake && names.length > 0);
  const today = useMemo(() => {
    if (!week) return null;
    const start = new Date().setHours(0, 0, 0, 0);
    return new Map(Array.from(week, ([name, turns]) => [name, turns.filter(turn => turn.startedAt >= start)]));
  }, [week]);
  const busy = names.some(name => readings.get(name)?.loading);
  return <section id={id} data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col text-xs text-zinc-200 [&_button]:focus-visible:outline-1 [&_button]:focus-visible:outline-sky-500">
    <header id={id + "-header"} className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
      <Gauge size={14} className="text-zinc-400" />
      <h2 id={id + "-title"} className="flex-1 whitespace-nowrap font-medium">AI Usage</h2>
      <div id={id + "-mode"} className="flex items-center gap-1">
        {["Used", "Remaining"].map((mode,i) => <button id={id + "-mode-" + i} type="button" key={mode}
          aria-pressed={remaining === Boolean(i)} onClick={() => setRemaining(Boolean(i))}
          className="rounded px-1.5 py-1 text-zinc-400 hover:text-zinc-100 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100">{mode}</button>)}
        <button id={id + "-refresh"} type="button" title="Refresh all" aria-label="Refresh all providers"
          disabled={busy || !names.some(name => supported.has(name))} onClick={() => names.forEach(name => store.refresh(name))}
          className="rounded p-1 hover:bg-zinc-800 disabled:opacity-50"><RefreshCw size={14} className={cn(busy && "motion-safe:animate-spin")} /></button>
      </div>
    </header>
    <div id={id + "-body"} className="min-h-0 flex-1 overflow-auto">
      {!ready ? <p id={id + "-loading"} className="p-3">Loading providers…</p> : names.length ? <>
        {names.some(name => supported.has(name) && name !== "codex") &&
          <label id={id + "-local-toggle"} className="flex cursor-pointer items-center gap-2 border-b border-zinc-800 px-3 py-2 text-zinc-300"
            title="Check recent provider session files on this device when account limits are unavailable. Only counts and report times are returned for local history.">
            <input id={id + "-include-local"} type="checkbox" checked={localSessions}
              onChange={event => store.setLocalSessions(event.target.checked)} />
            Include local sessions
          </label>}
        {names.map(name => <ProviderUsageRow id={id + "-" + encodeURIComponent(name)} key={name}
          name={name} label={label(name)} localSessions={localSessions}
          weekTokens={reportedTokens(week?.get(name) ?? [])} turns={week?.get(name)?.length ?? 0}
          localTokens={reportedTokens(today?.get(name) ?? [])} reading={readings.get(name)} now={now} remaining={remaining} refresh={() => store.refresh(name)} />)}
        <LocalUsageView id={id + "-local"} names={names} label={label} day={day} today={today} />
      </> : <p id={id + "-empty"} className="p-3 text-zinc-400">No enabled providers. <button id={id + "-settings"} type="button" className="text-sky-400 hover:underline" onClick={settings}>Open Settings → Agents</button></p>}
    </div>
  </section>;
});
