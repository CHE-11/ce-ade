import type { ModelDates } from "../../../../types/git";

export function ModelDateLabel({ id, model }: { id: string; model: ModelDates }) {
  const details = [
    model.estimatedFrom && `Estimate from ${model.estimatedFrom}`,
    model.releaseDate && `Released ${model.releaseDate}`,
    model.lastUpdated && `Updated ${model.lastUpdated}`,
  ].filter(Boolean).join(" \u00b7 ");
  if (!details) return null;
  return <p id={`${id}-dates`} title={details} className="text-[11px] leading-4 text-zinc-400">{details}</p>;
}
