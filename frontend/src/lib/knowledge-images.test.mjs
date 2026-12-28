import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { visibleKnowledgeSettings } from "../components/KnowledgeMode/knowledge-settings.ts";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && context.parentURL?.includes("/src/lib/") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { remarkWikiLinks } = await import("./knowledge-markdown.ts");
const { markdownSections } = await import("./markdown-sections.ts");
const images = await import("./knowledge-images.ts");
const { attachmentInsertion, imageToken, vaultImagePath } = images;
const paths = await import("./paths.ts");
const mediaTypes = await import("./media-types.ts");
const wiki = await import("./knowledge-wiki.ts");
const classes = await import("./cn.ts");
const { parseVaultSettings, serializeVaultFile } = await import("./knowledge-vault.ts");
hooks.deregister();

function loadModule(file, mocks) {
  const url = new URL(file, import.meta.url);
  const require = createRequire(url);
  const { outputText } = ts.transpileModule(readFileSync(url, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  new Function("exports", "require", "document", outputText)(exports, name => mocks[name] ?? (name.startsWith(".") ? {} : require(name)), { body: {} });
  return exports;
}

test("two clipboard images with the same name save to different files in the configured folder", async () => {
  const folders = [];
  const files = [];
  const { saveAttachmentFile } = loadModule("./knowledge-vault-io.ts", {
    "./paths": paths, "./knowledge-wiki": wiki,
    "./agent-client": { saveAgentMedia: async (name, mime, bytes) => {
      assert.equal(mime, "image/png");
      assert.equal(bytes, "AQI=");
      return { name: files.length + "-" + name, path: "/tmp/media" };
    } },
    "./workbench-client": {
      statPath: async (_, path) => ({ exists: folders.includes(path), folder: true }),
      createFolder: async (_, path) => folders.push(path),
      importPaths: async (root, folder, sources, name) => {
        assert.equal(root, "/vault");
        files.push(folder + "/" + name);
        return [files.at(-1)];
      },
    },
  });
  const file = new File([new Uint8Array([1, 2])], "image.png", { type: "image/png" });
  const save = () => saveAttachmentFile("/vault", "Media/Clipboard", file);
  assert.equal(await save(), "Media/Clipboard/0-image.png");
  assert.equal(await save(), "Media/Clipboard/1-image.png");
  assert.deepEqual(folders, ["Media/Clipboard"]);
});

test("Live Preview drag commits once, and Delete targets the displayed occurrence after frontmatter", () => {
  const edits = [];
  const markdown = "![[a.png]] and ![[a.png]]";
  const start = markdown.lastIndexOf("!");
  const original = markdown.replace("and", "`=this.label`");
  const doc = { id: "note", markdown, original, from: "log.md", offset: 12, edit: (...args) => edits.push(args) };
  const vault = { root: "/notes", paths: ["a.png"] };
  const { KnowledgeImage } = loadModule("../components/KnowledgeMode/KnowledgeImage.tsx", {
    "./VaultFiles": { VaultFiles: vault },
    "@/lib/media-types": mediaTypes,
    "@/lib/paths": paths, "@/lib/knowledge-images": images, "@/lib/cn": classes, "@/lib/workbench-client": {},
    react: {
      createContext: () => doc, useContext: context => context, useEffect() {},
      useState: () => [{ path: "a.png", root: vault.root, src: "data:image/png;base64,AQI=" }, () => {}],
      useRef: current => ({ current }),
    },
  });
  const frame = KnowledgeImage({ node: { position: { start: { offset: start }, end: { offset: markdown.length } } } });
  frame.props.ref.current = { getBoundingClientRect: () => ({ width: 200 }), parentElement: { clientWidth: 400 } };
  function findById(element, id) {
    if (!element?.props) return;
    if (element.props.id === id) return element.props;
    return [element.props.children].flat().map(child => findById(child, id)).find(Boolean);
  }
  const preview = findById(frame, frame.props.id + "-preview");
  assert.equal(preview.src, "data:image/png;base64,AQI=");
  assert.equal(preview.video, false);
  const handle = findById(frame, frame.props.id + "-resize");
  handle.onPointerDown({ button: 0, clientX: 50, currentTarget: { setPointerCapture() {} } });
  handle.onPointerMove({ clientX: 80 });
  assert.deepEqual(edits, []);
  handle.onPointerUp({ clientX: 100 });
  frame.props.onKeyDown({ key: "Delete", nativeEvent: {}, preventDefault() {}, stopPropagation() {} });
  const range = [12 + original.lastIndexOf("!"), 12 + original.length];
  assert.deepEqual(edits, [[...range, "![[a.png|250]]"], [...range, ""]]);
  assert.equal(images.imageSourceOffset("![[a.png]]", markdown, "![[a.png]]", start), -1);
});

test("preview opens the loaded image or video and isolates dialog keys from the note", () => {
  let open = false;
  const react = { useState: () => [open, value => { open = value; }], useRef: () => ({ current: null }), useEffect() {} };
  const dialog = loadModule("../components/Agent/AttachmentPreviewButton.tsx", { react });
  const { KnowledgeMediaPreviewButton } = loadModule("../components/KnowledgeMode/KnowledgeMediaPreviewButton.tsx", {
    react, "react-dom": { createPortal: child => child }, "@/lib/cn": classes, "../Agent/AttachmentPreviewButton": dialog,
  });
  for (const [label, video, src] of [["one.png", false, "data:image/png;base64,AQI="], ["two.mp4", true, "data:video/mp4;base64,AwQ="]]) {
    const render = () => KnowledgeMediaPreviewButton({ id: "preview", label, video, src, inline: true }).props.children;
    const [button, closed] = render();
    assert.equal(closed, false);
    assert.equal(button.props["aria-haspopup"], "dialog");
    assert.match(button.props.className, /top-1 left-1/);
    button.props.onClick();
    const modal = render()[1];
    assert.equal(modal.props.name, label);
    const content = modal.props.children.props.children;
    assert.equal(content.type, video ? "video" : "img");
    assert.equal(content.props.src, src);
    if (video) assert.equal(content.props.controls, true);
    const element = modal.type(modal.props);
    let stopped = false;
    element.props.onKeyDown({ key: "Delete", stopPropagation() { stopped = true; } });
    assert.ok(stopped);
    element.props.onClose();
    assert.equal(render()[1], false);
  }
});

test("pasted video embeds survive Markdown sanitization and resolve inside the vault", () => {
  const path = "clips/demo 1.MP4";
  const { text } = attachmentInsertion("", null, [path]);
  const html = renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [remarkWikiLinks], rehypePlugins: [rehypeRaw, rehypeSanitize],
  }, text));
  assert.match(html, /<img src="clips\/demo%201.MP4"/);
  assert.equal(vaultImagePath("notes/log.md", path, true, []), path);
  assert.equal(vaultImagePath("notes/log.md", "../clips/demo%201.MP4", false, []), path);
  assert.equal(vaultImagePath("log.md", "../outside.webm", false, []), null);
  assert.equal(mediaTypes.mediaInfo(path).mime, "video/mp4");
});

test("pasted image settings lead to the existing attachment folder", () => {
  const sections = visibleKnowledgeSettings("appearance", "pasted images");
  assert.deepEqual(sections.flatMap(section => section.fields.map(field => field.key)), ["attachmentFolder"]);
  assert.equal(parseVaultSettings({}).attachmentFolder, "attachments");
  const settings = parseVaultSettings({ attachmentFolder: "Media\\Screenshots/" });
  assert.equal(parseVaultSettings(JSON.parse(serializeVaultFile(settings))).attachmentFolder, "Media/Screenshots");
});

test("wiki images remain inline, distinct and editable after sanitizing Markdown", () => {
  const raw = "![[My pictures/screen.png|320]]";
  const source = "First " + raw + " and " + raw + "\n\n`" + raw + "`\n\n![[Other note]]";
  const offsets = [];
  const html = renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [remarkGfm, remarkWikiLinks],
    rehypePlugins: [rehypeRaw, rehypeSanitize, markdownSections],
    components: { img({ node, src }) {
      offsets.push([node.position.start.offset, node.position.end.offset]);
      return createElement("img", { src, alt: "" });
    } },
  }, source));
  const second = source.indexOf(raw, 7);
  assert.deepEqual(offsets, [[6, 6 + raw.length], [second, second + raw.length]]);
  assert.match(html, /My%20pictures\/screen.png/);
  assert.match(html, /Other note/);
});

test("paste replaces only the selected range and preserves surrounding text", () => {
  const text = "start replace end";
  const edit = attachmentInsertion(text, { start: 6, end: 13 }, ["pics/a.png", "pics/b.avif", "guide.pdf"]);
  assert.equal(text.slice(0, edit.start) + edit.text + text.slice(edit.end),
    "start \n\n![[pics/a.png]]\n\n![[pics/b.avif]]\n\n[[guide.pdf]]\n\n end");
  assert.equal(attachmentInsertion("", null, ["pics/a.png"]).text, "![[pics/a.png]]\n");
  assert.equal(attachmentInsertion("note\n\n", null, ["pics/a.png"]).text, "![[pics/a.png]]\n");
});

test("local images resolve before indexing, in subfolders and by wiki name, without leaving the vault", () => {
  const note = "notes/log.md";
  assert.equal(vaultImagePath(note, "saved/pic.png", true, []), "saved/pic.png");
  assert.equal(vaultImagePath(note, "pic.png", true, ["saved/pic.png"]), "saved/pic.png");
  assert.equal(vaultImagePath(note, "pic.png", false, []), "notes/pic.png");
  assert.equal(vaultImagePath(note, "../saved/a%20b.jpg", false, []), "saved/a b.jpg");
  for (const path of ["../../outside.png", "https://host/pic.png", "C:/outside.png", "file.txt", "%zz.png"]) {
    assert.equal(vaultImagePath(note, path, false, []), null);
  }
});

test("resize and reset preserve aliases, alt text, titles and the target", () => {
  for (const [original, resized] of [
    ["![[pics/a.png]]", "![[pics/a.png|321]]"],
    ["![[pics/a.png|A]]", "![[pics/a.png|A|321]]"],
    ['![A](../a.png "title")', '![A|321](../a.png "title")'],
  ]) {
    assert.equal(imageToken(original).resize(320.8), resized);
    assert.equal(imageToken(resized).width, 321);
    assert.equal(imageToken(resized).resize(null), original);
  }
  assert.equal(imageToken("![[a.jpg|280x160]]").resize(400), "![[a.jpg|400]]");
  assert.equal(imageToken("[[file.png]]"), null);
});
