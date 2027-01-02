import { expect, it } from "vitest";
import { blank, projectList, preferences, section, type Desktop } from "../../src/lib/list-filters";
import { demo } from "../../src/lib/demo";
import { initialCatalog, simulate } from "../../src/app/demo/DemoShell";
import { permitted } from "../../src/lib/catalog";

function fixture() {
  const data = initialCatalog(demo());
  data.projects.push({ id: "empty", name: "Archive", agents: [] });
  data.projects[0].worktrees = [{ id: "w", name: "branch" }];
  data.chats[0].worktree = "branch";
  data.chats[0].actions.push({ kind: "plan", title: "Review", body: "sync caching", id: "plan" });
  data.chats.push({
    ...data.chats[0],
    id: "failed",
    status: "failure",
    updated: 0,
    actions: [],
    worktree: undefined,
  });
  const desktop = { device: "home", thread: "demo", data } as Desktop;
  return (filters: Partial<typeof blank> = {}, sort = "Updated", attention = false) =>
    projectList([desktop], "", { ...blank, ...filters }, sort, attention, Date.now());
}

it("combines action search, tree, agent, time and status without changing routing", () => {
  const list = fixture();
  const filtered = list({
    query: "caching",
    tree: "Using a worktree",
    agent: "Codex",
    activity: "Last 7 days",
    status: "attention",
    action: "plan",
  });
  expect(filtered.groups).toHaveLength(1);
  expect(filtered.groups[0].waiting).toBe(2);
  expect(filtered.matching).toHaveLength(1);
  expect(filtered.entries).toHaveLength(4);
  expect(list({ tree: "Has worktrees" }).groups.map((p) => p.project.id)).toEqual(["ade"]);
  expect(list({ status: "failure" }).groups[0].failures).toBe(1);
  expect(list({ query: "missing" }).matching).toEqual([]);
});
it("orders groups and counts each actionable conversation once", () => {
  const list = fixture();
  expect(list({}, preferences(null, false).sort).groups[0].project.id).toBe("empty");
  expect(list({}, "Running first").groups[0].running).toBe(1);
  const model = list({}, "Priority", true);
  expect(model.matching.map((e) => section(e.chat))).toEqual([
    "Waiting for you",
    "Waiting for you",
    "Failures",
  ]);
  expect(model.groups[0].waiting).toBe(3);
});
it("filters unread completions separately from pending requests", () => {
  const data = initialCatalog(demo());
  data.chats.push({ ...data.chats[0], id: "finished", status: "attention", actions: [] });
  const desktop = { device: "home", thread: "demo", data } as Desktop;
  const ids = (status: string) => projectList([desktop], "", { ...blank, status }, "Priority", true, Date.now())
    .matching.map(entry => entry.chat.id);
  expect(ids("attention")).toEqual(["1", "3"]);
  expect(ids("unread")).toEqual(["finished"]);
});
it("keeps chat order stable when updated times match", () => {
  const data = initialCatalog(demo());
  for (const chat of data.chats) {
    chat.updated = 50;
    chat.status = "running";
    chat.actions = [];
  }
  const desktop = { device: "home", thread: "demo", data } as Desktop;
  const ids = () =>
    projectList([desktop], "", blank, "Updated", false, Date.now()).matching.map((entry) => entry.chat.id);
  const order = ids();
  data.chats.reverse();
  expect(ids()).toEqual(order);
  expect(order).toEqual([...order].sort());
});
it("loads saved views defensively", () => {
  expect(preferences("invalid", true)).toEqual({ compact: false, sort: "Priority" });
  expect(preferences('{"compact":true,"sort":"Project name"}', false)).toEqual({
    compact: true,
    sort: "Project name",
  });
  expect(preferences('{"sort":"Recent"}', false).sort).toBe("Project name");
  expect(preferences('{"sort":"Updated"}', false).sort).toBe("Updated");
});
it("respects permissions and simulates worktrees without changing the original catalog", () => {
  const data = initialCatalog(demo());
  const request = {
    kind: "worktree",
    project: "ade",
    id: data.chats[0].id,
    worktree: { repo: "main", branch: "feature/a" },
  } as const;
  expect(permitted({ ...data.access, send: false }, request)).toBe(false);
  expect(permitted(data.access, request)).toBe(true);
  const next = simulate(data, request, "id", 1);
  expect(next.chats[0].worktree).toBe("worktree-feature-a");
  expect(data.chats[0].worktree).toBeUndefined();
});
