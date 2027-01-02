import type { AgentSession } from "../../../../../types/agents";

/** Index the original sessions before visibility and ordering. Running-first
 * moves a whole team, but the synthetic rank never becomes a second turn. */
export function indexTeams<T extends AgentSession>(
  agents: { name: string; sessions: T[] }[],
  running: (agent: string, session: T) => boolean,
) {
  const members = new Map<T, { name: string; sessions: T[] }>();
  const active = new Set<AgentSession>();
  for (const agent of agents) {
    const roots = new Map<string, T>();
    for (const session of agent.sessions) {
      if (session.recordId && session.orchestratorId === session.recordId) {
        roots.set(session.recordId, session);
        members.set(session, { name: agent.name, sessions: [] });
      }
    }
    for (const session of agent.sessions) {
      if (!session.orchestratorId) continue;
      const parent = roots.get(session.orchestratorId);
      if (!parent || parent === session) continue;
      members.get(parent)!.sessions.push(session);
      if (running(agent.name, session)) active.add(parent);
    }
  }
  return { members, active };
}

/** Preserve the panel's order of roots and of siblings, even if activity sorting
 * placed the children first. An archived or filtered-out root must not make its
 * remaining transcripts unreachable. */
export function orchestrationRows<T extends { session: AgentSession; agentName?: string; source?: { project: { id: string } } }>(rows: T[], expanded: Record<string, boolean>) {
  const roots = new Map<string, T>();
  const parents = new Map<T, T[]>();
  const nested = new Map<T, T>();
  // Merged panels can contain two copies of the same record from different sources.
  const scope = (row: T) => JSON.stringify([row.source?.project.id, row.agentName, row.session.orchestratorId]);
  for (const row of rows) {
    const { session } = row;
    if (session.orchestratorId !== session.recordId || !session.recordId) continue;
    roots.set(scope(row), row);
    parents.set(row, []);
  }
  if (!parents.size) return { rows, parents, nested };
  for (const row of rows) {
    const { orchestratorId, recordId } = row.session;
    if (!orchestratorId || orchestratorId === recordId) continue;
    const parent = roots.get(scope(row));
    if (!parent) continue;
    parents.get(parent)!.push(row);
    nested.set(row, parent);
  }
  const visible: T[] = [];
  for (const row of rows) {
    if (nested.has(row)) continue;
    visible.push(row);
    const children = parents.get(row);
    if (children && expanded[`group:orchestrator:${row.session.recordId}`] !== false) visible.push(...children);
  }
  return { rows: visible, parents, nested };
}

/** History mixes API and agent rows. Anchor a family at its first matching
 * row (including the date bucket), then emit only the matching children.
 * Use the full roster for parent lookup so a child-only match has context. */
export function historyTeams<T extends AgentSession>(groups: { name: string; sessions: T[] }[]) {
  const { members } = indexTeams(groups, () => false);
  const parents = new Map<T, T>();
  const parentKeys = new Map<string, string>();
  for (const [parent, team] of members) for (const child of team.sessions) {
    parents.set(child, parent);
    parentKeys.set(`${team.name}:${child.name}`, `${team.name}:${parent.recordId}`);
  }

  function arrange<R extends { session: T } | { kind: "chat" }>(rows: R[]) {
    if (!parents.size) return rows;
    const roots: R[] = [];
    const families = new Map<T, T[]>();
    for (const row of rows) {
      if (!("session" in row)) { roots.push(row); continue; }
      const root = parents.get(row.session) ?? row.session;
      if (!members.has(root)) { roots.push(row); continue; }
      let children = families.get(root);
      if (!children) {
        families.set(root, children = []);
        roots.push({ ...row, session: root });
      }
      if (root !== row.session) children.push(row.session);
    }
    return roots.flatMap(row => {
      if (!("session" in row)) return [row];
      const children = families.get(row.session);
      return children?.length ? [row, ...children.map(session => ({ ...row, session }))] : [row];
    });
  }
  return { members, parents, parentKeys, arrange };
}
