import { Zap } from "lucide-react";
import { cn } from "@/lib/cn";

export function FastToggle({ id, active, onChange, disabled, label = "Fast" }: {
  id: string;
  active: boolean;
  onChange: (fast: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button id={id} type="button" aria-label={label} aria-pressed={active} disabled={disabled}
      aria-description="Request faster responses for subsequent messages. Additional usage costs may apply."
      title={label + (active ? " is on" : " is off") + ". Request faster responses. Additional usage costs may apply."}
      onClick={() => onChange(!active)}
      className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-xs focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50",
        active ? "bg-amber-400/15 text-amber-300 hover:bg-amber-400/25" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200")}>
      <Zap id={id + "-icon"} size={12} aria-hidden="true" fill={active ? "currentColor" : "none"} />
      Fast
    </button>
  );
}
