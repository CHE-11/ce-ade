import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as context from "./agent-context.ts";

async function load(file, imports, globals = {}) {
  const source = await readFile(new URL(file + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => imports[id], URL, ...globals });
  return exports;
}

const transfer = await load("./composer-transfer", { "./agent-context": context });
const ai = await load("./ai-chat-transfer", {
  "./composer-transfer": transfer,
  "./agent-mentions": await load("./agent-mentions", { "./markdown-fences": await load("./markdown-fences", {}) }),
  "./paths": await load("./paths", {}),
});

test("AI Chat keeps inline references, explicit selections and absolute files separate", () => {
  const items = [
    { path:"skill:attached", folder:false, selection:"internal" },
    { path:"main.ts", folder:false, selection:"selected code" },
    { path:"/photos/a b.png", folder:false, selection:null, absolute:true },
  ];
  const text = "Check @main.ts and @src/  \n";
  const value = ai.aiChatDraft(text, items);
  assert.deepEqual(JSON.parse(JSON.stringify(ai.aiChatPaste(value))), { text, attachments:items.slice(1) });
  assert.equal(transfer.readableDraft(value).includes("internal"), false);
  const chip = ai.aiChatChip(items, { attachmentId:"1" });
  assert.equal(chip.context[0].text, "selected code");
  const inline = ai.aiChatChip(items, { mentionToken:"main.ts" });
  assert.equal(transfer.readableDraft(inline), "@main.ts ");
  const cross = ai.aiChatPaste(transfer.inProject(inline, "/one", "/two"));
  assert.equal(cross.attachments[0].path, "/one/main.ts");
  assert.equal(cross.text.includes("@main.ts"), false);
});
const file = { id:"a", path:"src/main.ts", startLine:null, endLine:null, text:null, language:"ts" };
const selected = { ...file, id:"b", startLine:2, endLine:5, text:"let x = 4;", diagnostics:["unused x"] };
const media = { id:"m", name:"photo.jpg", path:"/one/photo.jpg", kind:"image", mime:"image/jpeg" };
const video = { ...media, id:"v", name:"clip.mp4", path:"/one/clip.mp4", kind:"video", mime:"video/mp4" };
const chat = { ...file, id:"c", path:"chat:codex:main", chat:{agent:"codex",session:"main",title:"Main"} };
const page = { ...file, id:"p", path:"https://example.invalid", page:{url:"https://example.invalid",selector:"#picker",name:"picker",title:"Page"}, text:"example" };
const draft = { text:"Inspect @src/main.ts\nKeep spacing  ", context:[file,selected,chat,page], media:[media,video] };

test("whole prompt keeps whitespace, paths, selections, diagnostics, media, chats and pages", () => {
  const plain = transfer.readableDraft(draft);
  assert.ok(plain.startsWith(draft.text));
  assert.equal(plain.match(/@src\/main.ts/g).length, 1);
  for (const line of ["src/main.ts:2-5","let x = 4;","unused x","Chat Main","#picker",media.path,video.path]) assert.ok(plain.includes(line));
  assert.equal(transfer.hasInput({text:"", context:[], media:[]}), false);
  assert.equal(transfer.hasInput({text:"", context:[file], media:[]}), true);
  assert.equal(transfer.hasInput({text:"", context:[], media:[video]}), true);
});

test("right-click picks only its chip, including inline media with a backing context", () => {
  const token = item => item.text === null ? item.path : null;
  assert.equal(transfer.attachmentAt(draft,{attachmentId:"b"},token).context[0], selected);
  assert.equal(transfer.attachmentAt(draft,{attachmentId:"m"},token).media[0], media);
  assert.equal(transfer.attachmentAt(draft,{attachmentMedia:"1"},token).media[0], video);
  assert.equal(transfer.attachmentAt(draft,{attachmentId:"gone"},token), null);
  const inline = { text:"See @photo.jpg", context:[{...file,path:"photo.jpg"}], media:[{...media,mentionToken:"photo.jpg"}] };
  const part = transfer.attachmentAt(inline,{mentionToken:"photo.jpg"},token);
  assert.equal(part.text, "@photo.jpg ");
  assert.equal(part.context.length, 1);
  assert.equal(part.media.length, 1);
  assert.equal(transfer.attachmentAt(draft,{mentionToken:"old.txt"},token).text,"@old.txt ");
});

test("clipboard only reattaches trusted copies and preserves source references across projects", () => {
  const plain = transfer.readableDraft(draft);
  const copy = { project:"/one", marker:"unique", plain, draft };
  const html = '<pre id="unique"></pre>';
  assert.equal(transfer.restoreCopy(copy,plain,"","/one"), null);
  assert.equal(transfer.restoreCopy(copy,plain + "extra",html,"/one"), null);
  assert.equal(transfer.restoreCopy(copy,plain,'<pre id="old"></pre>',"/one"), null);
  assert.equal(transfer.restoreCopy(copy,plain.replaceAll("\n","\r\n"),html,"/one"), draft);
  const different = transfer.restoreCopy(copy,plain,html,"/two");
  assert.equal(different.context[0].path, "/one/src/main.ts");
  assert.equal(different.context[2].chat.project, "/one");
  assert.equal(different.context[3], page);
  assert.equal(file.path, "src/main.ts");
});

test("clipboard chips copy as original text and never become project paths", () => {
  const text = "  hello\r\n@file\n".repeat(500);
  const pasted = { id: "clip", ...context.pastedTextContext(text) };
  const draft = { text: "", context: [pasted], media: [] };
  assert.equal(transfer.readableDraft(draft), text);
  assert.equal(transfer.inProject(draft, "/one", "/two").context[0], pasted);
});

test("paste appends independent attachment IDs and previews and ignores duplicates", () => {
  const input = { ...draft, media:[{ ...media,previewFile:new Blob(["preview"]),previewUrl:"blob:old" },video] };
  let index = 0;
  const append = prior => transfer.appendAttachments(prior, input, () => String(index++), path => path);
  const first = append({context:[file],media:[]});
  assert.equal(first.context.length, 4);
  assert.equal(first.media.length, 2);
  assert.notEqual(first.context[1].id, selected.id);
  assert.notEqual(first.media[0].previewUrl, "blob:old");
  assert.equal(append(first).media.length, 2);
  assert.equal(append(first).context.length, 4);
  URL.revokeObjectURL(first.media[0].previewUrl);
});

test("clipboard write round trips through both keyboard paste and the menu fallback", async () => {
  let items;
  const clipboard = {
    write: async data => { items = data; },
    read: async () => items,
    writeText: async text => { clipboard.text = text; },
    readText: async () => clipboard.text,
  };
  const api = await load("./composer-transfer", {"./agent-context":context}, {
    navigator:{clipboard}, crypto, Blob,
    ClipboardItem:class {
      constructor(data) { this.data = data; this.types = Object.keys(data); }
      async getType(type) { return this.data[type]; }
    },
    document:{ createElement:()=>({get outerHTML(){return '<pre id="' + this.id + '">' + this.textContent + '</pre>';}}) },
  });
  await api.copyDraft("/one",draft);
  const plain = await items[0].data["text/plain"].text();
  const html = await items[0].data["text/html"].text();
  assert.equal(plain, api.readableDraft(draft));
  const event = {getData:type => type === "text/html" ? html : plain};
  assert.equal(api.pastedDraft(event,"/one"),draft);
  assert.equal(await api.readDraftClipboard("/one"),draft);
  const aiDraft = ai.aiChatDraft("Look @src/ ", [{path:"my file",folder:false,selection:"sample"}]);
  await api.copyDraft("/one", aiDraft);
  const data = { getData: type => type === "text/html" ? aiHtml : aiPlain };
  const aiPlain = await items[0].data["text/plain"].text();
  const aiHtml = await items[0].data["text/html"].text();
  for (const pasted of [api.pastedDraft(data,"/one"), await api.readDraftClipboard("/one")]) {
    const restored = ai.aiChatPaste(pasted);
    assert.equal(restored.text, aiDraft.text);
    assert.equal(restored.attachments.length, 1);
    assert.equal(restored.attachments[0].selection, "sample");
  }
  await api.copyDraft("/one",{text:"next",context:[],media:[]});
  assert.equal(api.pastedDraft(event,"/one"),null);
  assert.equal(await api.readDraftClipboard("/one"),"next");
});
