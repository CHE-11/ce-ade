import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { MarkdownPreview } from "@/components/Editor/MarkdownPreview";
import { monaco } from "@/lib/monaco/setup";
import { markdownDropPath } from "@/lib/workbench-client";
import { emit } from "@tauri-apps/api/event";
import "@/index.css";
export { checkDrops } from "./markdown-drop.jsx";

const source = `# A title

A paragraph long enough to wrap over multiple lines when the editor is narrow. Keep the next heading steady.

## Next heading

- First item
- Second item

> Quoted text

~~~js
const a = 1;
const b = 2;
~~~

### Below

${"More content.\n\n".repeat(20)}`;

function click(node) {
  const bounds = node.getBoundingClientRect();
  flushSync(() => node.dispatchEvent(new MouseEvent("click", {
    bubbles: true, clientX: bounds.left + 9, clientY: bounds.top + 10,
  })));
}

function type(field, value) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
  flushSync(() => field.dispatchEvent(new InputEvent("input", { bubbles: true })));
}

function key(target, key) {
  flushSync(() => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
}

const layouts = [[340, "light"], [340, "dark"], [760, "light"], [760, "dark"]];

export async function checkImages({ project, image }) {
  const path = "2027.01.01_article/article.md";
  const embed = "![Two passes on a make-believe Texas plate.](two_masks.png)";
  const links = "[[_inbox_/connor.md]] ![[_inbox_/image.png]]";
  const text = `## How to print a license plate\n\n${embed}\n\n![Map](./assets/map%20%231.svg)\n\n${links}`;
  const model = monaco.editor.createModel(text);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "flex flex-col";
  const root = createRoot(host);
  const render = live => flushSync(() => root.render(<MarkdownPreview project={project} path={path} groupId="g1"
    model={model} readingPosition={{ current: { path: "", line: 1 } }} view={{ key: path, live }} />));
  async function decoded(alt, width) {
    for (let i = 0; i < 150; ++i) {
      const img = host.querySelector(`img[alt^="${alt}"]`);
      if (img?.naturalWidth === width && img.getBoundingClientRect().width > 0) return img;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error(`Could not preview ${alt} at ${width}px`);
  }
  for (const [width, mode] of layouts) {
    host.style.width = width + "px";
    document.documentElement.dataset.mode = mode;
    for (const live of [false, true]) {
      render(live);
      await decoded("Two passes", 32);
      const paragraph = host.querySelector("p:last-child");
      if (paragraph?.textContent !== links || paragraph.querySelector("em")) throw Error("Wiki path rendered as emphasis");
      if (live) {
        click(paragraph);
        const field = host.querySelector("textarea");
        if (field?.value !== links) throw Error("Wiki paths changed on edit");
        key(field, "Escape");
      }
    }
    click(await decoded("Two passes", 32));
    const field = host.querySelector("textarea");
    if (field?.value !== embed) throw Error("Clicking the image lost its relative reference");
    key(field, "Escape");
    await decoded("Two passes", 32);
  }
  // The referenced file can arrive after the Markdown. Deliver the same event as the project watcher.
  click(host.querySelector("h2"));
  const heading = host.querySelector("textarea");
  const added = await markdownDropPath(project, path, image);
  await emit("fs-changed", { project, paths: [added], overflow: false, git: false });
  if ((await decoded("Map", 37)).title) throw Error("Image recovery kept a stale error");
  if (!heading || document.activeElement !== heading) throw Error("Image refresh interrupted live editing");
  if (model.getValue(monaco.editor.EndOfLinePreference.LF) !== text) throw Error("Preview changed the Markdown");
  root.unmount();
  model.dispose();
  host.remove();
}

export function check() {
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "markdown-fixture";
  host.className = "flex flex-col";
  host.style.height = "460px";
  const root = createRoot(host);
  const model = monaco.editor.createModel(source);
  const readingPosition = { current: { path: "", line: 1 } };
  const render = live => flushSync(() => root.render(<MarkdownPreview project="test" path="file.md" groupId="g1"
    model={model} readingPosition={readingPosition} view={{ key: "file", live }} />));
  for (const [width, mode] of layouts) {
    host.style.width = width + "px";
    document.documentElement.dataset.mode = mode;
    render(true);
    const pane = host.firstElementChild;
    const top = () => pane.querySelector("h3").getBoundingClientRect().top;
    const stable = (actual, expected, label) => {
      if (Math.abs(actual - expected) > 1) throw Error(`${width}px ${mode} ${label}: ${expected} -> ${actual}`);
    };
    for (const tag of ["h1", "p", "h2", "li", "blockquote", "pre"]) {
      pane.scrollTop = 0;
      const node = pane.querySelector(tag);
      const run = node.querySelector("code, [data-md-text]");
      const bounds = node.getBoundingClientRect();
      const left = run.getBoundingClientRect().left;
      const text = node.textContent.trim();
      const font = getComputedStyle(run).font;
      const size = getComputedStyle(run).fontSize;
      const below = top();
      if (tag === "h1") key(pane, "Enter");
      else click(run);
      const input = pane.querySelector("textarea");
      if (!input || document.activeElement !== input) throw Error(`No focused editor for ${tag}`);
      stable(top(), below, tag + " shifts following heading");
      stable(input.getBoundingClientRect().top, bounds.top + (tag === "pre" ? 12 : 0), tag + " editor top");
      stable(input.getBoundingClientRect().left, left, tag + " text left");
      if (input.value !== text) throw Error(`Expected ${text}, got ${input.value}`);
      const style = getComputedStyle(input);
      if (style.fontSize !== size || (tag !== "pre" && style.font !== font)) throw Error(`Font changed for ${tag}: ${font} -> ${style.font}`);
      key(input, "Escape");
      stable(top(), below, tag + " exit");
    }
    pane.scrollTop = 67;
    pane.dispatchEvent(new Event("scroll"));
    click(pane.querySelector("p"));
    if (!pane.querySelector("p textarea")) throw Error("Expected in-place paragraph editor");
    stable(pane.scrollTop, 67, "partially visible paragraph");
    render(false);
    stable(pane.scrollTop, 67, "read mode scroll");
    render(true);
    stable(pane.scrollTop, 67, "live mode scroll");
  }
  if (model.getValue(monaco.editor.EndOfLinePreference.LF) !== source) throw Error("Activation changed the document");
  const pane = host.firstElementChild;
  pane.scrollTop = 0;
  const field = () => pane.querySelector("textarea");
  key(pane, "Enter");
  type(field(), "New title");
  if (model.getLineContent(1) !== "# New title") throw Error("Lost heading delimiter");
  field().setSelectionRange(0, 0);
  key(field(), "ArrowLeft");
  if (field().value !== "# New title" || field().selectionStart !== 1) throw Error("Cannot edit heading marker");
  key(field(), "Escape");
  click(pane.querySelector("li"));
  type(field(), "Changed\n  continuation");
  if (document.activeElement !== field()) throw Error("Lost focus on newline");
  click(pane.querySelector("li + li"));
  if (field().value !== "Second item") throw Error("Stale line after insertion");
  type(field(), "Updated");
  if (model.getLineContent(9) !== "- Updated") throw Error("Wrong list item updated");

  const yaml = `agent: pi\nsessionId: ${"a".repeat(78)}\nstatus: pi`;
  const body = "# Plan\nFirst **line**\nSecond line  \nThird line";
  flushSync(() => model.setValue(`---\n${yaml}\n---\n${body}`));
  for (const [width, mode] of layouts) {
    host.style.width = width + "px";
    document.documentElement.dataset.mode = mode;
    for (const live of [false, true]) {
      render(live);
      pane.scrollTop = 0;
      const header = pane.querySelector("pre");
      if (header?.textContent !== yaml || header.scrollWidth > header.clientWidth || pane.scrollWidth > pane.clientWidth) {
        throw Error(`Missing or overflowing YAML at ${width}px ${mode}`);
      }
      const [agent, first, session, second, status, last] = Array.from(header.children, el => el.getBoundingClientRect());
      if (agent.top !== first.top || session.top !== second.top || status.top !== last.top ||
          first.left !== second.left || first.left !== last.left || session.top < first.bottom || status.top < second.bottom) {
        throw Error(`YAML fields are not in aligned rows at ${width}px ${mode}`);
      }
      const paragraph = pane.querySelector("p");
      const height = parseFloat(getComputedStyle(paragraph).lineHeight);
      if (Math.abs(paragraph.getBoundingClientRect().height - 3 * height) > 1) throw Error("Lost or doubled a Markdown line break");
      if (!live) continue;
      click(header.querySelector("[data-md-text]:last-child"));
      if (field()?.value !== yaml || field().selectionStart < yaml.lastIndexOf("status:")) throw Error("Wrong live YAML position");
      if (field().scrollWidth > field().clientWidth) throw Error("YAML editor overflowed");
      key(field(), "Escape");
    }
  }
  key(pane, "Enter");
  type(field(), yaml + "\nowner: team");
  if (pane.querySelector("h1")?.dataset.mdStart !== "7") throw Error("Heading did not follow live YAML edit");
  key(field(), "Escape");
  if (model.getValue(monaco.editor.EndOfLinePreference.LF) !== `---\n${yaml}\nowner: team\n---\n${body}`) {
    throw Error("YAML edit changed delimiters or Markdown body");
  }
  root.unmount();
  model.dispose();
}
