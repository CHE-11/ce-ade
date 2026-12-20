const UNITS: [Intl.RelativeTimeFormatUnit, number, string][] = [
  ["year", 60 * 60 * 24 * 365, "y"],
  ["month", 60 * 60 * 24 * 30, "mo"],
  ["week", 60 * 60 * 24 * 7, "w"],
  ["day", 60 * 60 * 24, "d"],
  ["hour", 60 * 60, "h"],
  ["minute", 60, "m"],
  ["second", 1, "s"],
];

export function relativeTime(iso: string, compact = false) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return iso;
  const deltaSeconds = Math.round((then - Date.now()) / 1000);
  const abs = Math.abs(deltaSeconds);
  for (const [unit, size, suffix] of UNITS) {
    if (abs >= size || unit === "second") {
      if (compact) return `${deltaSeconds > 0 ? "+" : ""}${Math.round(abs / size)}${suffix}`;
      const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
      return format.format(Math.round(deltaSeconds / size), unit);
    }
  }
  return iso;
}

export function absoluteTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
