export const groups = {
  Workspace: ["Plan", "Agents"],
  Execution: ["Commands", "Changes", "Worktrees"],
  Insights: ["Activity", "Chat Stats"],
} as const;
export type SidekickView = typeof groups[keyof typeof groups][number];
export const DEFAULT_SIDEKICK_VIEW: SidekickView = "Changes";
export function sidekickView(value: unknown): SidekickView {
  return Object.values(groups).flat().find(name => name === value) ?? DEFAULT_SIDEKICK_VIEW;
}

function legacy(tool: unknown) {
  return tool === "commands" ? "Commands" : tool === "chatstats" ? "Chat Stats" : undefined;
}

export function migrateViewTab(value: unknown) {
  if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "view" || !("tool" in value)) return value;
  if (value.tool === "acpx" || value.tool === "paseo") return { ...value, tool: "logs" };
  if (value.tool === "plugins") return { ...value, tool: "skills" };
  const view = legacy(value.tool);
  if (view) return { ...value, tool: "sidekick", sidekickView: view };
  return value.tool === "sidekick"
    ? { ...value, sidekickView: sidekickView("sidekickView" in value ? value.sidekickView : null) }
    : value;
}

type Slot = { order?: unknown; active?: unknown; open?: unknown; topCount?: unknown };
type Layout = { left?: Slot; right?: Slot; bottomTools?: unknown; bottomTab?: unknown; bottomOpen?: unknown; sideView?: unknown; sidekickView?: unknown };
export function migrateSidekick<T extends Layout>(raw: T) {
  const slots = [raw.left, raw.right, { order: raw.bottomTools, active: raw.bottomTab, open: raw.bottomOpen }];
  const lists = slots.map(slot => Array.isArray(slot?.order) ? slot.order : []);
  const active = slots.find(slot => slot?.open && legacy(slot.active)) ?? slots.find(slot => legacy(slot?.active));
  const view = legacy(active?.active) ?? legacy(raw.sideView);
  const saved = lists.findIndex(list => list.includes("sidekick"));
  const owner = saved >= 0 ? saved : lists.findIndex(list => list.some(legacy));
  function normalize(index: number) {
    const slot = slots[index];
    if (!slot) return;
    const order: unknown[] = [];
    let topCount = 0;
    lists[index].forEach((item, i) => {
      if (legacy(item)) {
        if (saved >= 0 || owner !== index || order.includes("sidekick")) return;
        item = "sidekick";
      }
      if (item === "sidekick" && (index !== owner || order.includes(item))) return;
      order.push(item);
      if (typeof slot.topCount !== "number" || i < slot.topCount) topCount++;
    });
    const reveal = index === owner && !!active?.open;
    return { ...slot, ...(Array.isArray(slot.order) ? { order, topCount } : {}),
      active: reveal || legacy(slot.active) ? "sidekick" : slot.active, open: reveal || slot.open };
  }
  const bottom = normalize(2);
  return { ...raw, left: normalize(0), right: normalize(1), bottomTab: bottom?.active,
    bottomTools: bottom?.order, bottomOpen: bottom?.open, sidekickView: view ?? sidekickView(raw.sidekickView) };
}
