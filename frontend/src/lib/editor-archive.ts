type TabLike = {
  kind: string;
  agent?: string;
  session?: string;
  pinned?: boolean;
};

/** Unpinned tab ids that Close and Archive should act on. */
export function archiveTabIds(
  groupTabIds: readonly string[],
  selectedIds: readonly string[],
  activeId: string | null | undefined,
  tabs: Record<string, TabLike | undefined>,
) {
  const selected = selectedIds.filter((id) => groupTabIds.includes(id) && !tabs[id]?.pinned);
  if (selected.length > 0) return selected;
  if (activeId && groupTabIds.includes(activeId) && !tabs[activeId]?.pinned) return [activeId];
  return [];
}

/** Menu targets: the current multi-selection when it includes the opened tab, otherwise that tab. */
export function archiveMenuTabIds(
  menuTabId: string,
  selectedIds: readonly string[],
  tabs: Record<string, TabLike | undefined>,
) {
  const source = selectedIds.length > 1 && selectedIds.includes(menuTabId) ? selectedIds : [menuTabId];
  return source.filter((id) => tabs[id] && !tabs[id]?.pinned);
}

export function canArchiveTabs(tabIds: readonly string[], tabs: Record<string, TabLike | undefined>) {
  return tabIds.some((id) => tabs[id]?.kind === "agent" && Boolean(tabs[id]?.session) && !tabs[id]?.pinned);
}

/** Agent chats among the given tabs, grouped by provider. Pinned tabs are skipped. */
export function chatsToArchive(tabs: Array<TabLike | undefined | null>) {
  const byAgent = new Map<string, string[]>();
  for (const tab of tabs) {
    if (tab?.kind !== "agent" || !tab.agent || !tab.session || tab.pinned) continue;
    const names = byAgent.get(tab.agent) ?? [];
    if (!names.includes(tab.session)) names.push(tab.session);
    byAgent.set(tab.agent, names);
  }
  return byAgent;
}
