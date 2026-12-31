import { Gauge, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { BUILTIN_AGENTS, builtinAgentLabel, runtimeAgents, selectableAgents } from "../../lib/agent-models";
import { summarizeAllProviders, summarizeProviderUsage, type UsageSeverity } from "../../lib/ai-usage-status";
import { cn } from "../../lib/cn";
import { supported, type Reading } from "../../lib/provider-usage";
import { usageStore } from "../../lib/provider-usage-store";
import { useAgents } from "../../lib/stores/agents";
import { useLayout } from "../../lib/stores/layout";
import { useSettings } from "../../lib/stores/settings";
import { toastError } from "../../lib/stores/toasts";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { QuotaMeter } from "../Panels/AIUsagePanel/QuotaMeter";

const UNLISTED = new Set(["opencode", "pi"]);

function severityClass(severity: UsageSeverity) {
  if (severity === "critical") return "text-red-400";
  if (severity === "warning") return "text-amber-400";
  if (severity === "muted") return "text-zinc-500";
  return "text-zinc-200";
}

function providerSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "provider";
}

function providerNotice(name: string, reading: Reading | undefined) {
  const data = reading?.data;
  if (reading?.stale || data?.status === "failed") return "Refresh failed. Retry when connected.";
  if (data?.status === "unauthenticated") return "Sign in with the provider CLI, then refresh.";
  if (!data && supported.has(name)) return "Checking account…";
  if (data?.status === "unsupported" && name === "codex") return "Subscription limits unavailable for this sign-in.";
  if (data?.status === "unsupported") return "This CLI lacks quota support.";
  if (data?.status === "unavailable") return "Account limits unavailable.";
  if (!data?.windows.length && data?.credits == null) return "No quota limits reported.";
  return null;
}

export function AIUsageStatusItem() {
  const ready = useSettings(state => state.settings !== null);
  const config = useSettings(state => state.statusBarAiUsage);
  const saveConfig = useSettings(state => state.saveStatusBarAiUsage);
  const builtin = useAgents(state => state.runtime?.builtinAgents);
  const { customAgents, enabledAgents, agentOrder } = useSettings(state => state.agents);

  const names = useMemo(() => {
    if (!ready) return [];
    const known = builtin?.length ? builtin : BUILTIN_AGENTS;
    return selectableAgents(
      runtimeAgents([...known, ...customAgents.map(a => a.name.trim().toLowerCase()).filter(Boolean)]),
      enabledAgents,
      agentOrder,
    ).filter(name => !UNLISTED.has(name) && supported.has(name));
  }, [ready, builtin, customAgents, enabledAgents, agentOrder]);

  const membership = JSON.stringify([...names].sort());
  const labelOf = (name: string) =>
    customAgents.find(a => a.name.trim().toLowerCase() === name)?.label || builtinAgentLabel(name);

  const [awake, setAwake] = useState(!document.hidden);
  const [anchor, setAnchor] = useState<{ rect: DOMRect; trigger: HTMLButtonElement } | null>(null);
  const [now, setNow] = useState(Date.now);
  const panelRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const readings = useSyncExternalStore(usageStore.subscribe, usageStore.snapshot);

  useEffect(() => {
    const onVisibility = () => setAwake(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!awake || names.length === 0) return;
    const stop = usageStore.watch(JSON.parse(membership));
    return () => stop();
  }, [awake, membership, names.length]);

  useEffect(() => {
    if (!anchor) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !groupRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setAnchor(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const trigger = anchor.trigger;
        setAnchor(null);
        const target = trigger.isConnected ? trigger : groupRef.current?.querySelector<HTMLButtonElement>("button");
        target?.focus({ preventScroll: true });
      }
    };
    const onResize = () => setAnchor(null);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor]);

  if (!ready || names.length === 0) return null;

  const remaining = config.metric === "remaining";
  const showAll = config.display === "all";
  const busy = names.some(name => readings.get(name)?.loading);
  const combined = summarizeAllProviders(names, readings, remaining);

  const togglePopover = (button: HTMLButtonElement) => {
    if (anchor?.trigger === button) {
      setAnchor(null);
      return;
    }
    setNow(Date.now());
    setAnchor({ rect: button.getBoundingClientRect(), trigger: button });
  };

  const updateConfig = (patch: Partial<typeof config>) => {
    void saveConfig(patch).catch(() => toastError("Couldn’t save AI usage status bar setting. Try again."));
  };

  const popoverTitleLines = names.map(name => {
    const summary = summarizeProviderUsage(readings.get(name), remaining);
    return `${labelOf(name)}: ${summary.detail}`;
  });
  const combinedTitle = `AI Usage (${remaining ? "Remaining" : "Used"})\n${popoverTitleLines.join("\n")}\nClick for details and display options.`;

  return (
    <div id="status-group-ai-usage" ref={groupRef} className="flex h-full shrink-0 items-stretch">
      {showAll ? (
        <>
          <button
            id="status-ai-usage-metric"
            type="button"
            title={`AI Usage showing ${remaining ? "Remaining" : "Used"} in taskbar. Click for details and options.`}
            aria-label={`AI Usage (${remaining ? "Remaining" : "Used"}). Open details`}
            aria-haspopup="dialog"
            aria-expanded={Boolean(anchor)}
            aria-controls="status-ai-usage-popover"
            onClick={event => togglePopover(event.currentTarget)}
            className="flex h-full shrink-0 items-center gap-1 px-1.5 whitespace-nowrap text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-sky-500"
          >
            <Gauge id="status-ai-usage-metric-icon" className="size-[1.1em]" aria-hidden="true" />
            <span id="status-ai-usage-metric-label" className="text-zinc-500">{remaining ? "Left" : "Used"}</span>
          </button>
          {names.map(name => {
            const slug = providerSlug(name);
            const label = labelOf(name);
            const summary = summarizeProviderUsage(readings.get(name), remaining);
            const title = `${label} · ${summary.detail}\nClick for AI usage details and options.`;
            return (
              <button
                id={`status-ai-usage-${slug}`}
                key={name}
                type="button"
                title={title}
                aria-label={`${label}: ${summary.detail}`}
                aria-haspopup="dialog"
                aria-expanded={Boolean(anchor)}
                aria-controls="status-ai-usage-popover"
                onClick={event => togglePopover(event.currentTarget)}
                className={cn(
                  "flex h-full shrink-0 items-center gap-1 px-1.5 whitespace-nowrap tabular-nums hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-sky-500",
                  severityClass(summary.severity),
                )}
              >
                {hasAgentBrand(name) ? (
                  <AgentBrandIcon id={`status-ai-usage-${slug}-icon`} agent={name} className="size-[1.05em]" />
                ) : (
                  <span id={`status-ai-usage-${slug}-name`} className="max-w-16 truncate text-zinc-400">{label}</span>
                )}
                <span id={`status-ai-usage-${slug}-value`}>{summary.compact}</span>
              </button>
            );
          })}
        </>
      ) : (
        <button
          id="status-ai-usage"
          type="button"
          title={combinedTitle}
          aria-label={`AI Usage: ${combined.text}. Open details`}
          aria-haspopup="dialog"
          aria-expanded={Boolean(anchor)}
          aria-controls="status-ai-usage-popover"
          onClick={event => togglePopover(event.currentTarget)}
          className={cn(
            "flex h-full shrink-0 items-center gap-1 px-1.5 whitespace-nowrap tabular-nums hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-sky-500",
            severityClass(combined.severity),
          )}
        >
          {combined.loading && !combined.highlightProvider ? (
            <Loader2 id="status-ai-usage-spinner" className="size-[1.1em] motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <Gauge id="status-ai-usage-icon" className="size-[1.1em]" aria-hidden="true" />
          )}
          {combined.highlightProvider && hasAgentBrand(combined.highlightProvider) && (
            <AgentBrandIcon id="status-ai-usage-brand" agent={combined.highlightProvider} className="size-[1em]" />
          )}
          <span id="status-ai-usage-label">{combined.text}</span>
        </button>
      )}

      {anchor
        ? createPortal(
            <div
              id="status-ai-usage-popover"
              ref={panelRef}
              role="dialog"
              aria-labelledby="status-ai-usage-popover-title"
              data-covers-browser=""
              className="fixed z-50 flex max-h-[75vh] w-80 max-w-[calc(100vw-1rem)] flex-col rounded-lg border border-zinc-700 bg-zinc-900 text-xs leading-5 text-zinc-200 shadow-2xl"
              style={{
                right: Math.max(
                  8,
                  Math.min(
                    window.innerWidth - anchor.rect.right,
                    window.innerWidth - Math.min(320, window.innerWidth - 16) - 8,
                  ),
                ),
                bottom: window.innerHeight - anchor.rect.top + 8,
              }}
            >
              <header
                id="status-ai-usage-popover-header"
                className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2"
              >
                <div id="status-ai-usage-popover-heading" className="flex items-center gap-1.5 font-medium text-zinc-100">
                  <Gauge id="status-ai-usage-popover-icon" className="size-3.5 text-zinc-400" aria-hidden="true" />
                  <span id="status-ai-usage-popover-title">AI Usage</span>
                </div>
                <button
                  id="status-ai-usage-popover-refresh"
                  type="button"
                  title="Refresh all providers"
                  aria-label="Refresh all providers"
                  disabled={busy}
                  onClick={() => names.forEach(name => usageStore.refresh(name))}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500 disabled:opacity-50"
                >
                  <RefreshCw id="status-ai-usage-popover-refresh-icon" className={cn("size-3.5", busy && "motion-safe:animate-spin")} aria-hidden="true" />
                </button>
              </header>

              <div
                id="status-ai-usage-popover-controls"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2"
              >
                <div id="status-ai-usage-metric-switch" role="group" aria-label="Usage metric" className="flex items-center gap-0.5 rounded bg-zinc-950 p-0.5">
                  {(["used", "remaining"] as const).map(metric => (
                    <button
                      id={`status-ai-usage-metric-${metric}`}
                      key={metric}
                      type="button"
                      aria-pressed={config.metric === metric}
                      onClick={() => updateConfig({ metric })}
                      className="rounded px-2 py-0.5 text-zinc-400 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100"
                    >
                      {metric === "used" ? "Used" : "Remaining"}
                    </button>
                  ))}
                </div>
                <div id="status-ai-usage-display-switch" role="group" aria-label="Taskbar display" className="flex items-center gap-0.5 rounded bg-zinc-950 p-0.5">
                  {(["popover", "all"] as const).map(display => (
                    <button
                      id={`status-ai-usage-display-${display}`}
                      key={display}
                      type="button"
                      aria-pressed={config.display === display}
                      onClick={() => updateConfig({ display })}
                      className="rounded px-2 py-0.5 text-zinc-400 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100"
                    >
                      {display === "popover" ? "Popover" : "Show all"}
                    </button>
                  ))}
                </div>
              </div>

              <div id="status-ai-usage-popover-list" className="min-h-0 flex-1 divide-y divide-zinc-800 overflow-y-auto">
                {names.map(name => {
                  const slug = providerSlug(name);
                  const rowId = `status-ai-usage-row-${slug}`;
                  const label = labelOf(name);
                  const reading = readings.get(name);
                  const data = reading?.data;
                  const notice = providerNotice(name, reading);
                  return (
                    <section id={rowId} key={name} aria-labelledby={`${rowId}-title`} className="space-y-2 px-3 py-2.5">
                      <div id={`${rowId}-header`} className="flex items-center gap-2">
                        {hasAgentBrand(name) && <AgentBrandIcon id={`${rowId}-icon`} agent={name} className="size-3.5" />}
                        <span id={`${rowId}-title`} className="min-w-0 flex-1 truncate font-medium text-zinc-100">{label}</span>
                        {data?.plan && (
                          <span id={`${rowId}-plan`} className="max-w-[35%] truncate capitalize text-zinc-400">{data.plan}</span>
                        )}
                        <button
                          id={`${rowId}-refresh`}
                          type="button"
                          disabled={reading?.loading}
                          aria-label={`Refresh ${label}`}
                          title={`Refresh ${label}`}
                          onClick={() => usageStore.refresh(name)}
                          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500 disabled:opacity-50"
                        >
                          <RefreshCw id={`${rowId}-refresh-icon`} className={cn("size-3", reading?.loading && "motion-safe:animate-spin")} aria-hidden="true" />
                        </button>
                      </div>
                      {data?.windows.map((row, index) => (
                        <QuotaMeter key={row.id} id={`${rowId}-window-${index}`} row={row} now={now} remaining={remaining} />
                      ))}
                      {data?.credits != null && (
                        <div id={`${rowId}-credits`} className="flex justify-between tabular-nums">
                          <span id={`${rowId}-credits-label`} className="text-zinc-400">Credits remaining</span>
                          <span id={`${rowId}-credits-value`} className="font-medium">{data.credits}</span>
                        </div>
                      )}
                      {notice && (
                        <p id={`${rowId}-notice`} role="status" className="text-zinc-400">{notice}</p>
                      )}
                    </section>
                  );
                })}
              </div>

              <footer
                id="status-ai-usage-popover-footer"
                className="flex items-center justify-between border-t border-zinc-800 px-3 py-2"
              >
                <button
                  id="status-ai-usage-open-panel"
                  type="button"
                  onClick={() => {
                    setAnchor(null);
                    useLayout.getState().showTool("usage");
                  }}
                  className="text-sky-400 hover:underline focus-visible:outline-1 focus-visible:outline-sky-500"
                >
                  Open AI Usage panel
                </button>
                <span id="status-ai-usage-popover-hint" className="text-zinc-500">
                  {showAll ? "All shown in bar" : "Popover mode"}
                </span>
              </footer>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
