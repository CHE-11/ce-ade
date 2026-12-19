import test from "node:test";
import assert from "node:assert/strict";
import { findHeading, markdownTarget } from "./markdown-links.ts";

test("Markdown links resolve against their file or project", () => {
  const from = "docs/start.md";
  assert.deepEqual(markdownTarget(from, "#First%20steps"), { path: from, heading: "First steps" });
  assert.deepEqual(markdownTarget(from, "../guide/a%20b.mdx#intro"), { path: "guide/a b.mdx", heading: "intro" });
  assert.equal(markdownTarget(from, "/README.md").path, "README.md");
  for (const url of ["../../x", "%2e%2e/%2e%2e/x", "//host/x", "file:///x", "%zz", "C:\\x"]) {
    assert.equal(markdownTarget(from, url), null);
  }
});

test("heading navigation handles formatting, Unicode and duplicate names", () => {
  const headings = ["A café!", "A café!", "A café"].map(textContent => ({ textContent }));
  assert.equal(findHeading(headings, "A café"), headings[0]);
  assert.equal(findHeading(headings, "a-café-1"), headings[1]);
  assert.equal(findHeading(headings, "a-café-2"), headings[2]);
  assert.equal(findHeading(headings, "missing"), undefined);
});
