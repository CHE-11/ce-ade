import assert from "node:assert/strict";
import test from "node:test";
import { filterOutline, searchDocs } from "./docs-search.ts";

const pages = [{
  id: "setup",
  title: "Setup",
  headings: [
    { level: 1, id: "setup", text: "Setup" },
    { level: 2, id: "tools", text: "Tools" },
    { level: 3, id: "git", text: "Git credentials" },
    { level: 3, id: "terminal", text: "Terminal" },
    { level: 2, id: "themes", text: "Themes" },
  ],
  body: "# Setup\n## Tools\n### Git credentials\nUse a keychain.\n### Terminal\n## Themes",
}, { id: "intro", title: "Introduction", headings: [], body: "Welcome" }];

test("outline matches retain the page and parent, without unrelated siblings", () => {
  const outline = filterOutline(pages, "  CRED git ");
  assert.deepEqual(outline.map(item => item.page.id), ["setup"]);
  assert.deepEqual(outline[0].groups, [{ heading: pages[0].headings[1], children: [pages[0].headings[2]] }]);
  assert.deepEqual(filterOutline(pages, "intro").map(item => item.page.id), ["intro"]);
  assert.deepEqual(filterOutline(pages, " ").map(item => item.page), pages);
});

test("body text is searchable across all docs even when the outline excludes that page", () => {
  assert.deepEqual(filterOutline(pages, "keychain"), []);
  assert.equal(searchDocs(pages, "keychain")[0].headingId, "git");
});
