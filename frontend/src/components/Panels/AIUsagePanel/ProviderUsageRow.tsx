import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { cn } from "../../../lib/cn";
import { openAppLink } from "../../../lib/open-link";
import { reportProviders, supported, type Reading } from "../../../lib/provider-usage";
import { QuotaMeter } from "./QuotaMeter";

const links = new Map([
  ["gemini", "https://console.cloud.google.com/apis/dashboard"],
  ["cursor", "https://cursor.com/dashboard?tab=usage"],
  ["claude", "https://claude.ai/settings/usage"],
  ["codex", "https://chatgpt.com/codex/settings/usage"],
  ["copilot", "https://github.com/settings/copilot"],
]);

export function ProviderUsageRow({ id, name, label, localSessions, turns, weekTokens, localTokens, reading, now, remaining, refresh }: {
  id: string; name: string; label: string; localSessions: boolean; turns: number; weekTokens: number | null; localTokens: number | null; reading?: Reading; now: number; remaining: boolean; refresh: () => void;
}) {
  const data = reading?.data;
  const [linkError, setLinkError] = useState(false);
  const link = links.get(name);
  const report = reportProviders.has(name);
  const fallback = !data?.windows.length && data?.credits == null;
  const tokens = data?.todayTokens ?? localTokens;
  const recent = data?.recentTokens;
  const hasActivity = tokens != null || recent != null || turns > 0;
  const empty = localSessions ? "No recent usage record found." : "Include local sessions to check for recent usage.";
  const message = reading?.stale || data?.status === "failed" ? "Refresh failed. Retry when connected."
    : data?.status === "unauthenticated" ? "Sign in with the provider CLI, then refresh."
    : !data && supported.has(name) ? (report ? "Checking usage reports…" : "Checking account…")
    : fallback && hasActivity ? "Account limits unavailable."
    : (report || name === "opencode" || name === "antigravity") && fallback ? empty
    : data?.status === "unsupported" && name === "codex" ? "Subscription limits unavailable for this sign-in."
    : data?.status === "unsupported" && name === "copilot" ? "This CLI lacks quota support. Check for updates."
    : data?.status === "unavailable" && name === "claude" ? data.plan ? "Enable the Claude status line for account limits. " + empty : "Check Claude CLI sign-in."
    : data?.status === "unavailable" ? "Check CLI sign-in. " + empty
    : !data ? "Account limits unavailable. Check the provider dashboard or CLI." : null;
  return <section id={id} aria-labelledby={id + "-title"} className="space-y-3 border-b border-zinc-800 px-3 py-3">
    <div id={id + "-header"} className="flex items-center gap-2">
      {hasAgentBrand(name) && <AgentBrandIcon id={id + "-icon"} agent={name} />}
      <h3 id={id + "-title"} title={label} className="min-w-0 flex-1 truncate font-medium">{label}</h3>
      {data?.plan && <span id={id + "-plan"} className="max-w-[40%] truncate capitalize text-zinc-400">{data.plan}</span>}
      {supported.has(name) && <button id={id + "-refresh"} type="button" disabled={reading?.loading}
        aria-label={"Refresh " + label} title={"Refresh " + label} onClick={refresh}
        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50">
        <RefreshCw size={13} className={cn(reading?.loading && "motion-safe:animate-spin")} />
      </button>}
    </div>
    {data?.windows.map((row, i) => <QuotaMeter key={row.id} id={id + "-window-" + i} row={row} now={now} remaining={remaining} />)}
    {data?.credits != null && <div id={id + "-credits"} className="flex justify-between">Credits remaining <span id={id + "-balance"}>{data.credits}</span></div>}
    {name === "openclaw" && !!data?.windows.length && <p id={id + "-overlap"}>May include usage shown by other providers.</p>}
    {fallback && tokens != null && <div id={id + "-tokens"} className="flex flex-wrap justify-between gap-x-2">
      <span id={id + "-token-label"} className="text-zinc-400">Today · {data?.todayTokens != null ? "Tokscale" : "ce-ade"}</span>
      <span id={id + "-token-total"} className="tabular-nums">{tokens.toLocaleString()} tokens</span>
    </div>}
    {fallback && (turns > 0 || tokens == null) && <div id={id + "-week"} className="flex flex-wrap justify-between gap-x-2">
      <span id={id + "-week-label"} className="text-zinc-400">ce-ade · Last 7 days</span>
      <span id={id + "-week-count"} className="tabular-nums">{weekTokens != null ? weekTokens.toLocaleString() + " tokens" : turns + (turns === 1 ? " retained turn" : " retained turns")}</span>
    </div>}
    {fallback && recent != null && <div id={id + "-recent"} className="flex flex-wrap justify-between gap-x-2">
      <span id={id + "-recent-label"} className="text-zinc-400">Latest local reading</span>
      <span id={id + "-recent-count"} className="tabular-nums">{recent.toLocaleString()} tokens</span>
    </div>}
    {message && <div id={id + "-notice"} role="status" className="text-zinc-400">{message}
      {link && !reading?.loading && <button id={id + "-link"} type="button" className="block text-sky-400 hover:underline"
        onClick={() => void openAppLink(link).catch(() => setLinkError(true))}>{linkError ? "Retry opening dashboard" : "View provider dashboard ↗"}</button>}
    </div>}
    {data?.status === "ok" && <div id={id + "-updated"} className="text-xs text-zinc-400">
      {reading?.stale ? "Stale · " : ""}{data.source} · {new Date(data.measuredAt).toLocaleString()}
    </div>}
  </section>;
}
