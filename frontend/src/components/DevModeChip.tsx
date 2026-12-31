import { devPair } from "@/lib/dev-pair-runtime";

export function DevModeChip({ id }: { id: string }) {
  if (!import.meta.env.DEV) return null;

  return (
    <div id={id} className="pointer-events-none flex shrink-0 items-center px-1">
      <span
        id={`${id}-chip`}
        className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-300"
      >
        {devPair?.label ?? "DEV MODE"}
      </span>
    </div>
  );
}
