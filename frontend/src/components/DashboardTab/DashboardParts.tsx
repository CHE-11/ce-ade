import type { LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { cn } from "../../lib/cn";
import { useClock } from "./clock";
import { waitLabel } from "./review-queue";

export function ProviderIcon({ id, agent, className }: { id: string; agent: string; className?: string }) {
  return hasAgentBrand(agent)
    ? <AgentBrandIcon id={id} agent={agent} className={cn("size-3.5 shrink-0", className)} />
    : <span id={id} aria-hidden className={cn("size-3.5 shrink-0 rounded-sm bg-zinc-700", className)} />;
}

type SectionProps = {
  id: string;
  title: string;
  count?: number;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
};

export function Section({ id, title, count, action, className, children }: SectionProps) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={cn("min-w-0", className)}>
      <header id={`${id}-header`} className="mb-1.5 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
        <h2 id={`${id}-title`} tabIndex={-1} className="text-[12px] font-medium text-zinc-100 outline-none">{title}</h2>
        {count === undefined ? null : <span id={`${id}-count`} className="text-[11px] text-zinc-400 tabular-nums">{count}</span>}
        {action ? <div id={`${id}-action`} className="ml-auto flex items-center gap-1">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "id" | "title"> & { id: string; label: string; icon: LucideIcon };

export function IconButton({ id, label, icon: Icon, className, ...props }: IconButtonProps) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 aria-expanded:bg-zinc-800 aria-expanded:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500 disabled:opacity-40",
        className,
      )}
      {...props}
    >
      <Icon id={`${id}-icon`} size={14} />
    </button>
  );
}

/** A quiet text action in a section header or row. */
export function TextButton({ id, className, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "id"> & { id: string }) {
  return (
    <button
      id={id}
      type="button"
      className={cn("rounded px-1.5 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500 disabled:opacity-40", className)}
      {...props}
    />
  );
}

/** How long ago something happened, kept up to date. */
export function Age({ id, at, prefix = "", className }: { id: string; at: number; prefix?: string; className?: string }) {
  const now = useClock(15_000);
  const label = waitLabel(now - at);
  return (
    <time id={id} dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()} className={cn("shrink-0 text-[11px] whitespace-nowrap text-zinc-400 tabular-nums", className)}>
      {prefix && label !== "Just now" ? `${prefix} ${label}` : label}
    </time>
  );
}

type SegmentedProps<T extends string | number> = {
  id: string;
  label: string;
  value: T;
  options: readonly { value: T; label: string; title?: string }[];
  onChange: (value: T) => void;
};

export function Segmented<T extends string | number>({ id, label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div id={id} role="group" aria-label={label} className="flex rounded-md bg-zinc-900 p-0.5">
      {options.map((option) => (
        <button
          id={`${id}-${option.value}`}
          key={option.value}
          type="button"
          title={option.title}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className="h-6 rounded px-2 text-xs whitespace-nowrap text-zinc-400 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500 aria-pressed:bg-zinc-800 aria-pressed:font-medium aria-pressed:text-zinc-100"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
