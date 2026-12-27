import { cn } from "../lib/cn";
import { useLayout } from "../lib/stores/layout";

export function RailLabelsSwitch({ id, labels }: { id: string; labels: boolean }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-label="Rail labels"
      aria-checked={labels}
      title={labels ? "Hide rail labels" : "Show rail labels"}
      onClick={() => useLayout.getState().toggleRailLabels()}
      className="group sticky bottom-0 z-10 flex w-full shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 bg-chrome py-1 text-zinc-400 hover:text-zinc-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400"
    >
      <span
        id={id + "-wrap"}
        className={cn(
          "inline-flex h-3 w-6 items-center rounded-full border motion-safe:transition-colors",
          labels ? "border-sky-500/80 bg-sky-600" : "border-zinc-600 bg-zinc-800 group-hover:border-zinc-500",
        )}
      >
        <span
          id={id + "-thumb"}
          className={cn(
            "size-2 rounded-full bg-white shadow-sm motion-safe:transition-transform",
            labels ? "translate-x-3" : "translate-x-0.5",
          )}
        />
      </span>
      <span id={id + "-caption"} className="py-0.5 text-[8px] leading-[1.15]">Labels</span>
    </button>
  );
}
