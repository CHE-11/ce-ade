import type { QuotaWindow } from "../../../types/git";
import { meter, type Reading } from "./provider-usage";

export type UsageSeverity = "normal" | "warning" | "critical" | "muted";

export type ProviderStatusSummary = {
  /** Compact taskbar text, e.g. "42%", "∞", "…", or "—". */
  compact: string;
  /** Human-readable detail for tooltips and aria-labels. */
  detail: string;
  /** Highest usedPercent among windows, used for severity and sorting. */
  usedPercent: number | null;
  severity: UsageSeverity;
  loading: boolean;
  window: QuotaWindow | null;
};

export function severityOf(usedPercent: number | null): UsageSeverity {
  if (usedPercent == null) return "normal";
  if (usedPercent >= 95) return "critical";
  if (usedPercent >= 80) return "warning";
  return "normal";
}

/** Pick the quota window closest to its limit so the taskbar surfaces the tightest constraint. */
export function primaryQuotaWindow(windows: readonly QuotaWindow[]): QuotaWindow | null {
  let best: QuotaWindow | null = null;
  for (const row of windows) {
    if (row.unlimited) continue;
    if (row.usedPercent == null) continue;
    if (!best || (best.usedPercent ?? -1) < row.usedPercent) best = row;
  }
  return best ?? windows[0] ?? null;
}

export function summarizeProviderUsage(reading: Reading | undefined, remaining: boolean): ProviderStatusSummary {
  const data = reading?.data;
  const loading = Boolean(reading?.loading);
  if (!data) {
    return {
      compact: loading ? "…" : "—",
      detail: loading ? "Checking account…" : "Usage unavailable",
      usedPercent: null,
      severity: "muted",
      loading,
      window: null,
    };
  }

  const row = primaryQuotaWindow(data.windows);
  if (row) {
    if (row.unlimited) {
      return {
        compact: "∞",
        detail: `${row.label}: Unlimited`,
        usedPercent: 0,
        severity: "normal",
        loading,
        window: row,
      };
    }
    const { value, text } = meter(row, remaining);
    if (value != null) {
      const compact = `${Math.round(value)}%`;
      const suffix = remaining ? "remaining" : "used";
      return {
        compact,
        detail: `${row.label}: ${text} ${suffix}`,
        usedPercent: row.usedPercent,
        severity: severityOf(row.usedPercent),
        loading,
        window: row,
      };
    }
  }

  if (data.credits != null) {
    return {
      compact: data.credits,
      detail: `Credits remaining: ${data.credits}`,
      usedPercent: null,
      severity: "normal",
      loading,
      window: null,
    };
  }

  const detail =
    reading?.stale || data.status === "failed"
      ? "Refresh failed"
      : data.status === "unauthenticated"
        ? "Sign in required"
        : data.status === "unsupported"
          ? "Quota unsupported"
          : "Limits unavailable";

  return {
    compact: "—",
    detail,
    usedPercent: null,
    severity: "muted",
    loading,
    window: null,
  };
}

export type CombinedStatusSummary = {
  /** Compact text for the single popover trigger button. */
  text: string;
  /** Provider name of the most constrained reading, if any. */
  highlightProvider: string | null;
  severity: UsageSeverity;
  loading: boolean;
};

export function summarizeAllProviders(
  providers: readonly string[],
  readings: ReadonlyMap<string, Reading>,
  remaining: boolean,
): CombinedStatusSummary {
  let worstProvider: string | null = null;
  let worstSummary: ProviderStatusSummary | null = null;
  let anyLoading = false;
  let anyUnlimited = false;

  for (const name of providers) {
    const summary = summarizeProviderUsage(readings.get(name), remaining);
    if (summary.loading) anyLoading = true;
    if (summary.window?.unlimited) anyUnlimited = true;
    if (summary.usedPercent != null && !summary.window?.unlimited) {
      if (!worstSummary || (worstSummary.usedPercent ?? -1) < summary.usedPercent) {
        worstProvider = name;
        worstSummary = summary;
      }
    }
  }

  if (worstSummary && worstProvider) {
    return {
      text: `${worstSummary.compact} ${remaining ? "left" : "used"}`,
      highlightProvider: worstProvider,
      severity: worstSummary.severity,
      loading: anyLoading,
    };
  }

  if (anyUnlimited) {
    return {
      text: "∞",
      highlightProvider: null,
      severity: "normal",
      loading: anyLoading,
    };
  }

  return {
    text: "AI Usage",
    highlightProvider: null,
    severity: "muted",
    loading: anyLoading,
  };
}
