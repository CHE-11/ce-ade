import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({ resolve: (specifier, context, next) => next(/^\.\/[\w-]+$/.test(specifier) ? specifier + ".ts" : specifier, context) });
const { groupTranscript } = await import("./agent-transcript-rows.ts");
const { chatImageFile, chatImagePng, chatImageSources, runImages } = await import("./chat-images.ts");

const SHOT = "file:///C:/Users/Me%20(work)/chat-attachments/ab12.png";

test("clipboard PNG uses the original screenshot dimensions and reports encoding failures", async () => {
  const png = new Blob(["pixels"], { type: "image/png" });
  const canvas = {
    getContext: () => ({ drawImage: (...args) => assert.deepEqual(args, [image, 0, 0]) }),
    toBlob: (done, type) => { assert.equal(type, "image/png"); done(png); },
  };
  const image = {
    width: 176, height: 99, naturalWidth: 1920, naturalHeight: 1080,
    ownerDocument: { createElement: () => canvas },
  };
  assert.equal(await chatImagePng(image), png);
  assert.deepEqual([canvas.width, canvas.height], [1920, 1080]);
  canvas.toBlob = done => done(null);
  await assert.rejects(chatImagePng(image), /PNG/);
});

test("a saved screenshot is read from the folder it is in", () => {
  assert.deepEqual(chatImageFile(SHOT, null, true), { root: "C:/Users/Me (work)/chat-attachments/", path: "ab12.png", name: "ab12.png" });
  assert.deepEqual(chatImageFile("file:///C:/shot.png", null, true), { root: "C:/", path: "shot.png", name: "shot.png" });
  assert.deepEqual(chatImageFile("file:///home/me/shot.png", null, false), { root: "/home/me/", path: "shot.png", name: "shot.png" });
  assert.deepEqual(chatImageFile("file:///shot.png", null, false), { root: "/", path: "shot.png", name: "shot.png" });
});

test("a relative image belongs to the project", () => {
  assert.deepEqual(chatImageFile("./docs/a%20b.png?raw=1", "C:\\repo", true), { root: "C:\\repo", path: "docs/a b.png", name: "a b.png" });
  assert.equal(chatImageFile("docs/a.png", null, true), null);
});

test("an image address never reaches another computer", () => {
  for (const src of ["file://server/share/a.png", "file:////server/share/a.png", "file:///%5C%5Cserver/share/a.png",
    "file:///%5C%5C%3F%5CUNC%5Cserver%5Cshare%5Ca.png", "file:///%3F%3F/UNC/server/share/a.png", "file:///C://server/a.png",
    "//server/a.png", "\\\\server\\share\\a.png", "%5C%5Cserver/a.png".replaceAll("%5C", "\\")]) {
    assert.equal(chatImageFile(src, "C:\\repo", true), null, src);
  }
  assert.equal(chatImageFile("file:////server/share/a.png", null, false), null);
});

test("web addresses and other files are not local images", () => {
  for (const src of [undefined, "", "https://example.com/a.png", "data:image/png;base64,AA", "file:///C:/notes.txt", "file:///C:/%zz.png", "file:///C:/a%00.png"]) {
    assert.equal(chatImageFile(src, "C:\\repo", true), null, String(src));
  }
});

test("a message lists its images and leaves other text alone", () => {
  const escaped = SHOT.replaceAll(")", "\\)");
  assert.deepEqual(chatImageSources(`\n\n![Image](${escaped})\n\nDone.\n\n![a \\] b](file:///C:/two.png)\n\n`), [SHOT, "file:///C:/two.png"]);
  assert.deepEqual(chatImageSources("See `![Image](file:///C:/a.png)` and ![web](https://example.com/a.png)"), []);
});

test("tools with images remain visible between folded activities", () => {
  const tool = { kind: "tool", turnId: "turn", title: "Read", status: "completed", id: "read" };
  const shot = { ...tool, id: "shot", images: ["file:///shot.png"] };
  assert.deepEqual(groupTranscript([tool, shot, { ...tool, id: "edit" }]).map(row => row.kind),
    ["activity", "item", "activity"]);
});

test("tool images stay visible in a folded run without duplicates or images from other turns", () => {
  const tool = (...images) => ({ kind: "tool", images });
  const shown = "file:///C:/shown.png";
  assert.deepEqual(runImages([tool("old"), tool(SHOT, shown), tool(SHOT),
    { kind: "message", text: `![Image](${shown})` }, tool("new")], 1, 4, 3), [SHOT]);
});

test("a finished run lists each image its final reply does not show", () => {
  const message = (text) => ({ kind: "message", turnId: "t", text });
  const image = (name) => `\n\n![Image](file:///C:/${name}.png)\n\n`;
  const items = [{ kind: "user", turnId: "t", text: image("mine") }, message(image("one")), { kind: "tool", turnId: "t" },
    message(image("two") + image("one")), message(image("three")), message(image("three") + "Done.")];
  assert.deepEqual(runImages(items, 1, 6, 5), ["file:///C:/one.png", "file:///C:/two.png"]);
  assert.deepEqual(runImages(items, 1, 5, 0), ["file:///C:/one.png", "file:///C:/two.png", "file:///C:/three.png"]);
});
