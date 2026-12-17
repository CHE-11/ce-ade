export function selectProjects(
  order: string[],
  selected: string[],
  anchor: string | null,
  id: string,
  range: boolean,
  additive: boolean,
) {
  const next = new Set(additive ? selected : []);
  const start = anchor === null ? -1 : order.indexOf(anchor);
  const end = order.indexOf(id);
  if (range && start >= 0 && end >= 0) {
    for (const item of order.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(item);
    return { ids: next, anchor };
  }
  if (!range && next.has(id)) next.delete(id);
  else next.add(id);
  return { ids: next, anchor: id };
}
