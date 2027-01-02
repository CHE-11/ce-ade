import { failed, needsAttention, unreadCompletion, type Chat, type Catalog } from "./catalog";
import type { Feed } from "./feed";

type Row = Feed["threads"][number] & { storageDevice?: string };
export type Desktop = Row & { data: Catalog };
export type Entry = { desktop: Desktop; chat: Chat; key: string };
export function keyOf(d: Row, id: string) {
  return JSON.stringify([d.storageDevice ?? d.device, d.thread, id]);
}

export const sorts = ["Updated", "Project name", "Priority", "Running first"];
export const blank = {
  query: "",
  project: "",
  status: "",
  tree: "",
  agent: "",
  activity: "",
  action: "",
};
export type Filters = typeof blank;
export function preferences(raw: string | null, attention: boolean) {
  const defaults = { compact: false, sort: attention ? "Priority" : "Project name" };
  try {
    const saved = JSON.parse(raw || "{}");
    return {
      compact: saved.compact === true,
      sort: sorts.find((s) => s === saved.sort) ?? defaults.sort,
    };
  } catch {
    return defaults;
  }
}
export function section(c: Chat) {
  if (c.actions.length) return "Waiting for you";
  if (failed(c)) return "Failures";
  if (unreadCompletion(c)) return "Unread completions";
  return c.status === "running" ? "Running" : "Activity";
}
export const sections = ["Waiting for you", "Failures", "Unread completions", "Running", "Activity"];
export function projectList(
  all: Desktop[],
  device: string,
  f: Filters,
  sort: string,
  attention: boolean,
  now: number,
) {
  // Keep the full scoped collection for routing, independently of presentation filters.
  const devices = device ? all.filter((d) => d.device === device) : all;
  const entries = devices.flatMap((desktop) =>
    desktop.data.chats.map((chat) => ({ desktop, chat, key: keyOf(desktop, chat.id) })),
  );
  const projects = devices.flatMap((desktop) =>
    desktop.data.projects.map((project) => ({
      desktop,
      project,
      key: keyOf(desktop, project.id),
      rows: [] as Entry[],
      waiting: 0,
      failures: 0,
      running: 0,
      latest: 0,
    })),
  );
  const index = new Map(projects.map((p) => [p.key, p]));
  const currentProject = index.has(f.project) ? f.project : "";
  const needle = f.query.trim().toLowerCase();
  const since =
    f.activity === "Today"
      ? new Date(now).setHours(0, 0, 0, 0)
      : f.activity
        ? now - (f.activity === "Last 7 days" ? 7 : 30) * 86400000
        : 0;
  const candidates = projects.filter(
    (p) =>
      (!currentProject || currentProject === p.key) &&
      (f.tree !== "Has worktrees" || p.project.worktrees?.length),
  );
  const allowed = new Set(candidates);
  const byProject = (e: Entry) => index.get(keyOf(e.desktop, e.chat.project))!;
  const nameMatch = (name: string) => name.toLowerCase().includes(needle);
  const matching = entries.filter((e) => {
    const p = byProject(e),
      c = e.chat;
    if (
      !allowed.has(p) ||
      (attention && !needsAttention(c)) ||
      (f.agent && c.agent !== f.agent) ||
      (f.tree === "Using a worktree" && !c.worktree) ||
      (since && c.updated < since) ||
      (f.action && !c.actions.some((a) => a.kind === f.action))
    )
      return false;
    if (
      f.status &&
      !(f.status === "failure"
        ? failed(c)
        : f.status === "attention"
          ? c.actions.length
          : f.status === "unread" ? unreadCompletion(c) : c.status === f.status)
    )
      return false;
    if (
      needle &&
      !nameMatch(p.project.name) &&
      ![c.title, c.worktree, ...c.actions.flatMap((a) => [a.title, a.body])].some(
        (v) => v && nameMatch(v),
      )
    )
      return false;
    p.latest = Math.max(p.latest, c.updated);
    p.waiting += c.actions.length;
    if (failed(c)) p.failures++;
    if (c.status === "running") p.running++;
    return true;
  });
  const populated = new Set(matching.map(byProject));
  const groups = candidates.filter(
    (p) =>
      populated.has(p) ||
      (!attention &&
        !f.agent &&
        !f.status &&
        !f.action &&
        !since &&
        f.tree !== "Using a worktree" &&
        nameMatch(p.project.name)),
  );
  const compare = (a: (typeof projects)[number], b: (typeof projects)[number]) =>
    sort === "Project name"
      ? a.project.name.localeCompare(b.project.name)
      : sort === "Running first"
        ? b.running - a.running
        : sort === "Priority"
          ? b.waiting - a.waiting || b.failures - a.failures
          : 0;
  matching.sort(
    (a, b) =>
      (sort === "Priority"
        ? sections.indexOf(section(a.chat)) - sections.indexOf(section(b.chat))
        : sort === "Running first"
          ? Number(b.chat.status === "running") - Number(a.chat.status === "running")
          : compare(byProject(a), byProject(b))) ||
        b.chat.updated - a.chat.updated ||
        a.chat.id.localeCompare(b.chat.id),
  );
  for (const e of matching) byProject(e).rows.push(e);
  groups.sort((a, b) => compare(a, b) || b.latest - a.latest || a.key.localeCompare(b.key));
  return {
    entries,
    projects,
    groups,
    currentProject,
    matching,
    needle,
    visibleProjects: new Set(groups.map((p) => p.key)),
  };
}
export type Model = ReturnType<typeof projectList>;
