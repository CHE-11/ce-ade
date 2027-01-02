import assert from "node:assert/strict";
import test from "node:test";
import { hasPromptAttachment, isLargePaste, pastedTextContext, remoteAttachmentContext } from "./agent-context.ts";

test("paste thresholds cover long lines and many short lines without counting CRLF twice", () => {
  assert.equal(isLargePaste("x".repeat(8192)), false);
  assert.equal(isLargePaste("x".repeat(8193)), true);
  for (const newline of ["\n", "\r", "\r\n"]) {
    assert.equal(isLargePaste(newline.repeat(99)), false);
    assert.equal(isLargePaste(newline.repeat(100)), true);
  }
});

test("clipboard context keeps the exact input and can stand alone without changing file-only sends", () => {
  const text = "  café\r\n@foo\n".repeat(1000);
  const clip = pastedTextContext(text, true);
  assert.match(clip.path, /^Pasted code/);
  assert.equal(clip.text, text);
  assert.ok(formatAgentContext(clip).includes(text));
  assert.equal(hasPromptAttachment([clip], []), true);
  assert.equal(hasPromptAttachment([fileContext("/p", false, "foo")], []), false);
  assert.equal(hasPromptAttachment([], [{}]), true);
});

test("remote drafts resolve media once and never include another chat or a browser page", () => {
  const result = remoteAttachmentContext("/a", [
    { path:"src", folder:true, text:null },
    { path:"shot.png", text:null },
    { path:"part.txt", text:"only this line" },
    { path:"other", text:"transcript", chat:{} },
    { path:"url", text:"web context", page:{} },
  ], [{path:"/a/shot.png"}, {path:"/outside/movie.mp4"}]);
  assert.deepEqual(result, { paths:["/a/src","/a/shot.png","/outside/movie.mp4"], inline:["only this line"], skipped:true });
});
test("remote selections are inline and repeated attachment paths are scoped to the selected project",()=>{
  const context=[{path:"notes.md",text:"selection"},{path:"shot.png",text:null}];
  for(const project of ["/one","/two"]) {
    const transfer=remoteAttachmentContext(project,context,[{path:"shot.png"},{path:"file.pdf"}]);
    assert.deepEqual(transfer.paths,[project+"/shot.png",project+"/file.pdf"]);
    assert.deepEqual(transfer.inline,["selection"]);
  }
});
import { fileAttachment, fileHistory } from "./standalone-context.ts";

test("standalone chat includes one current snapshot and permits media", () => {
  const path = "/a/notes.md";
  assert.deepEqual(fileAttachment(path, "draft", [{path, folder:false}]), [{path, folder:false, absolute:true, selection:"draft"}]);
  assert.equal(fileAttachment("/a/file.pdf", null, [])[0].selection, null);
});

test("older state and distinct same-name files restore safely", () => {
  assert.deepEqual(fileHistory(null), {active:"", recent:[]});
  const recent = ["/a/x", "/b/x"];
  assert.deepEqual(fileHistory({active:recent[1], recent:[...recent, recent[0]]}), {active:recent[1], recent});
  assert.equal(fileHistory({active:"missing", recent}).active, "");
});
import { buildErrorAgentContext, fileContext, formatAgentContext, insertMentionTokens, insertPathMentions, pathMentionToken, projectFolders, projectTabDrop, resolveAttachedPath, simpleAttachmentContext } from "./agent-context.ts";

test("dropped skills work in empty drafts and preserve surrounding text", () => {
  const tokens = ["skill:react-2"];
  assert.deepEqual(insertMentionTokens("", 0, tokens), { text: "@skill:react-2 ", caret: 15 });
  assert.deepEqual(insertMentionTokens("Use here", 3, tokens), { text: "Use @skill:react-2 here", caret: 19 });
});

test("drops in a draft preserve the suffix and leave the caret after the chips", () => {
  const tokens = [pathMentionToken("src/a.ts"), pathMentionToken("My folder/", true)];
  const prefix = 'Read @src/a.ts @"My folder/" ';
  assert.deepEqual(insertPathMentions("Read next", 4, tokens), { text: prefix + "next", caret: prefix.length });
  assert.deepEqual(insertPathMentions("Readnext", 4, tokens), { text: prefix + "next", caret: prefix.length });
  assert.equal(insertPathMentions("", 0, tokens), null);
});

test("Simple sends a dropped image once alongside the source file, selection and picked UI", () => {
  const root = "C:\\repo";
  const source = fileContext(root, false, "src/Button.tsx");
  const image = fileContext(root, false, "assets/button.png");
  const selection = { ...source, text: "const size = 12", startLine: 7 };
  const element = { ...source, path: "https://example.test/", text: "padding: 8px",
    page: { url: "https://example.test/", selector: "#save", name: "Save", title: "Form" } };
  const result = simpleAttachmentContext(root, [source, image, selection, element], [
    { path: "C:\\repo\\assets\\button.png" }, { path: "C:\\captures\\cropped.png" },
  ]);
  assert.deepEqual(result.files, ["src/Button.tsx"]);
  assert.deepEqual(result.inline, [selection, element]);
  assert.match(result.content, /Button\.tsx:7/);
  assert.match(result.content, /#save/);
  assert.match(result.content, /padding: 8px/);
  assert.doesNotMatch(result.content, /button\.png|cropped\.png/);
});

test("Simple leaves plain prompts alone and never asks for browser tools for an empty page", () => {
  assert.deepEqual(simpleAttachmentContext("/repo", [], []), { files: [], inline: [], content: "" });
  const page = { url: "https://example.test/", selector: "body", name: "Page", title: "Page" };
  const context = [{ path: page.url, page, text: "" }];
  const { files, content } = simpleAttachmentContext("/repo", context, []);
  assert.deepEqual(files, []);
  assert.equal(content, "Browser page: https://example.test/");
});

test("disk file context preserves external PDFs and resolves arbitrary local files", () => {
  const pdf = "C:/Downloads/Project brief.pdf";
  assert.equal(formatAgentContext(fileContext("C:/repo", false, pdf)), "@" + pdf);
  assert.equal(formatAgentContext(fileContext("/repo", false, "/repo/LICENSE")), "@LICENSE");
  assert.equal(formatAgentContext(fileContext("/repo", true, "/repo/data.xyz")), "@/repo/data.xyz");
});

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

test("buildErrorAgentContext includes trimmed surrounding lines, path, and deduplicated diagnostics", () => {
  const lines = [
    "",
    "const header = true;",
    "type Row = IOrderAuditTrailItem;",
    "const tail = 1;",
    "",
  ];
  const ctx = buildErrorAgentContext({
    path: "src/orders.ts",
    language: "typescript",
    lines,
    range: { startLineNumber: 3, endLineNumber: 3 },
    markers: [
      {
        startLineNumber: 3,
        startColumn: 12,
        endLineNumber: 3,
        endColumn: 32,
        severityLabel: "Error",
        source: "ts",
        code: "2304",
        message: "Cannot find name 'IOrderAuditTrailItem'.",
      },
      {
        startLineNumber: 3,
        startColumn: 12,
        endLineNumber: 3,
        endColumn: 32,
        severityLabel: "Error",
        source: "ts",
        code: "2304",
        message: "Cannot find name 'IOrderAuditTrailItem'.",
      },
    ],
  });
  assert.equal(ctx.path, "src/orders.ts");
  assert.equal(ctx.language, "typescript");
  assert.equal(ctx.startLine, 2);
  assert.equal(ctx.endLine, 4);
  assert.equal(ctx.text, "const header = true;\ntype Row = IOrderAuditTrailItem;\nconst tail = 1;");
  assert.deepEqual(ctx.diagnostics, ["3:12 Error ts 2304: Cannot find name 'IOrderAuditTrailItem'."]);
});

test("resolveAttachedPath avoids double-joining cross-project paths and resolves active-project paths", () => {
  assert.deepEqual(
    resolveAttachedPath("/repo-a", false, "/repo-b", "src/index.ts"),
    { contextPath: "/repo-b/src/index.ts", mediaPath: "/repo-b/src/index.ts" },
  );
  assert.deepEqual(
    resolveAttachedPath("/repo-a", false, "/repo-b", "/repo-b/src/index.ts"),
    { contextPath: "/repo-b/src/index.ts", mediaPath: "/repo-b/src/index.ts" },
  );
  assert.deepEqual(
    resolveAttachedPath("C:\\repo-a", false, "C:\\repo-b", "C:\\repo-b\\img.png"),
    { contextPath: "C:\\repo-b\\img.png", mediaPath: "C:\\repo-b\\img.png" },
  );
  assert.deepEqual(
    resolveAttachedPath("/repo-a", false, "/repo-a", "src/app.ts"),
    { contextPath: "src/app.ts", mediaPath: "/repo-a/src/app.ts" },
  );
  assert.deepEqual(
    resolveAttachedPath("/repo-a", false, "/repo-a", "/repo-a/src/app.ts"),
    { contextPath: "src/app.ts", mediaPath: "/repo-a/src/app.ts" },
  );
  assert.deepEqual(
    resolveAttachedPath("/repo-a", true, "/repo-a", "/repo-a/src/app.ts"),
    { contextPath: "/repo-a/src/app.ts", mediaPath: "/repo-a/src/app.ts" },
  );
  assert.deepEqual(
    resolveAttachedPath("/repo-a", false, "", "src/tab.ts"),
    { contextPath: "src/tab.ts", mediaPath: "/repo-a/src/tab.ts" },
  );
});

test("formatAgentContext formats code snippets, line ranges, diagnostics, and path references", () => {
  assert.equal(
    formatAgentContext({
      path: "src/orders.ts",
      startLine: 2,
      endLine: 4,
      text: "const header = true;\ntype Row = Missing;",
      language: "typescript",
      diagnostics: ["3:12 Error ts 2304: Cannot find name 'Missing'."],
    }),
    "src/orders.ts:2-4\n```typescript\nconst header = true;\ntype Row = Missing;\n```\nDiagnostics:\n3:12 Error ts 2304: Cannot find name 'Missing'.",
  );
  assert.equal(
    formatAgentContext({
      path: "src/app.ts",
      startLine: 10,
      endLine: 10,
      text: "const x = 1;",
      language: "typescript",
    }),
    "src/app.ts:10\n```typescript\nconst x = 1;\n```",
  );
  assert.equal(
    formatAgentContext({
      path: "src/dir",
      startLine: null,
      endLine: null,
      text: null,
      language: "",
      folder: true,
    }),
    "@src/dir/",
  );
});
