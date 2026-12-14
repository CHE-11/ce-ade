import assert from "node:assert/strict";
import test from "node:test";
import { projectFolders, projectTabDrop } from "./agent-context.ts";

test("group drops use local members in group order, including hidden rows", () => {
  const projects = [
    { id: "a", path: "/a", localPath: true },
    { id: "b", path: "/b", localPath: true },
    { id: "remote", path: "/remote", localPath: false },
    { id: "other", path: "/other", localPath: true },
  ];
  assert.deepEqual(projectFolders(projects, ["b", "remote", "missing", "a", "b"]), { kind: "folders", paths: ["/b", "/a"] });
  assert.deepEqual(projectFolders(projects, []).paths, []);
  assert.deepEqual(projectFolders(projects).paths, ["/a", "/b", "/other"]);
  assert.deepEqual(projectFolders([projects[0]]).paths, ["/a"]);
});

test("tab drops distinguish files, working folders and URLs", () => {
  for (const kind of ["file", "diff", "stash"]) {
    assert.deepEqual(projectTabDrop({ kind, path: "index.ts" }, "/repo/index.ts", "index.ts"),
      { kind: "file", path: "/repo/index.ts" });
  }
  for (const kind of ["terminal", "graph", "prs", "stash"]) {
    assert.deepEqual(projectTabDrop({ kind }, "/repo", "Repo"), { kind: "folders", paths: ["/repo"] });
  }
  const url = "https://example.com";
  assert.deepEqual(projectTabDrop({ kind: "browser", url }, null, "Home"), { kind: "browser", url, title: "Home" });
});
