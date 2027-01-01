import type { ThinkingMode } from "../../../types/git";
import { cn } from "../lib/cn";

const levels = {
  default: { steps: 0, color: "text-white [[data-mode=light]_&]:text-zinc-50" },
  none: { steps: 0, color: "text-zinc-400" },
  minimal: { steps: 1, color: "text-sky-400" },
  low: { steps: 2, color: "text-emerald-400" },
  medium: { steps: 3, color: "text-amber-400" },
  high: { steps: 4, color: "text-orange-400 [[data-mode=light]_&]:text-orange-700" },
  xhigh: { steps: 5, color: "text-rose-400 [[data-mode=light]_&]:text-rose-700" },
  max: { steps: 6, color: "text-fuchsia-400 [[data-mode=light]_&]:text-fuchsia-700" },
} satisfies Record<ThinkingMode | "default", { steps: number; color: string }>;

export function thinkingLevelColor(level?: ThinkingMode | null) {
  return levels[level ?? "default"].color;
}

const outline = "M12 5a3 3 0 0 0-6 0 4 4 0 0 0-2.5 6A4 4 0 0 0 4 17.5 4 4 0 0 0 12 18a4 4 0 0 0 8-.5 4 4 0 0 0 .5-6.5A4 4 0 0 0 18 5a3 3 0 0 0-6 0Z";
const folds = "M12 5v13M9 13q3-1 3-4 0 3 3 4M4 17.5l2 .5m14-.5-2 .5M6 5l.5 1.5M18 5l-.5 1.5";

export function ThinkingLevelIcon({ id, level, size = 16 }: { id: string; level?: ThinkingMode | null; size?: number }) {
  const { steps, color } = levels[level ?? "default"];
  // The silhouette runs from y=2 to y=22. Clip both the fill and its contrasting folds together.
  const top = 22 - (20 * steps) / 6;
  return (
    <svg id={id} aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
      className={cn("shrink-0", color)} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path id={id + "-outline"} d={outline} />
      <path id={id + "-folds"} d={folds} />
      {steps > 0 && (
        <g id={id + "-fill"} style={{ clipPath: `inset(${(top / 24) * 100}% 0 0)` }}>
          <path id={id + "-body"} d={outline} fill="currentColor" stroke="none" />
          <path id={id + "-detail"} d={folds} stroke="var(--app-zinc-950)" strokeWidth={1.5} />
        </g>
      )}
    </svg>
  );
}
