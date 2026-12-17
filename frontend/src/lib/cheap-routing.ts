import type { CheapProgress, CheapStage } from "../../../types/git";
import type { TokenUsage } from "../../../types/agents";

export function acceptCheap(previous: CheapProgress | undefined, update: CheapProgress) {
  return !previous || (previous.status === "running" && update.revision > previous.revision &&
    previous.project === update.project && previous.agent === update.agent &&
    previous.session === update.session && previous.turnId === update.turnId);
}

export function cheapTotals(stages: CheapStage[], lead: string | null, parse: (data: unknown) => TokenUsage | null) {
  const ceiling = stages.find(s => s.model === lead)?.price;
  let amount = 0, baseline = 0, priced = Boolean(ceiling && stages.length);
  const usage: TokenUsage = { input:null, output:null, total:null, cachedRead:null, cachedWrite:null, thought:null };
  let reported = 0;
  for (const stage of stages) {
    const counts = parse(stage.usage);
    if (counts) {
      reported++;
      for (const field of Object.keys(usage) as (keyof TokenUsage)[]) {
        const count = counts[field];
        if (count != null) usage[field] = (usage[field] ?? 0) + count;
      }
    }
    if (!ceiling || !stage.price || counts?.input == null || counts.output == null) {
      priced = false;
      continue;
    }
    amount += counts.input * stage.price[0] + counts.output * stage.price[1];
    baseline += counts.input * ceiling[0] + counts.output * ceiling[1];
  }
  return { usage, reported, estimate: priced ? { cost:amount / 1e6, baseline:baseline / 1e6 } : null };
}
