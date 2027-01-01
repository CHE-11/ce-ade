import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { MarkdownPreview } from "@/components/Editor/MarkdownPreview";
import { installMarkdownEditorDrop, markdownReference } from "@/lib/markdown-drop";
import { nativeFileDropTarget, startPathDrag } from "@/lib/path-drag";
import { monaco } from "@/lib/monaco/setup";
import { useToasts } from "@/lib/stores/toasts";

function assert(ok, message) {
  if (!ok) throw Error(message);
}

async function waitFor(check, message) {
  for (let i = 0; i < 150; ++i) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw Error(`${message()}: ${JSON.stringify(useToasts.getState().toasts)}`);
}

// Drive real Monaco, React and Tauri file operations in a disposable project.
export async function checkDrops({ project, image, file }) {
  const path = "docs/guide.md";
  const link = "[API \\[v1\\].pdf](../API%20%5Bv1%5D.pdf)";
  const embed = "![map #1.svg](./assets/map%20%231.svg)";
  assert(markdownReference(path, "docs/夜 (1)%.PNG") === "![夜 (1)%.PNG](./%E5%A4%9C%20%281%29%25.PNG)", "Unsafe Markdown URL");
  const host = document.body.appendChild(document.createElement("div"));
  host.style.cssText = "position:fixed;top:0;left:0;width:340px;height:320px;display:flex;flex-direction:column";
  const source = "Before\r\nHere\r\nAfter";
  const model = monaco.editor.createModel(source);
  const editor = monaco.editor.create(host, { model, minimap: { enabled: false } });
  editor.render(true);
  assert(!installMarkdownEditorDrop(editor, project, "guide.ts"), "Code editor captured a file drop");
  const detach = installMarkdownEditorDrop(editor, project, path);
  const point = editor.getScrolledVisiblePosition({ lineNumber: 2, column: 3 });
  const x = point.left, y = point.top + point.height / 2;
  const drop = (paths, left = x, top = y) => nativeFileDropTarget({ type: "drop", paths,
    position: { x: left * devicePixelRatio, y: top * devicePixelRatio } }) === null;
  assert(drop([file, image]), "Source drop was not accepted");
  await waitFor(() => model.getValue() !== source, () => "No source edit");
  assert(model.getValue() === `Before\r\nHe${link}\r\n${embed}re\r\nAfter`, `Misplaced source drop: ${model.getValue()}`);
  assert(editor.getPosition().column === embed.length + 1, "Source cursor not after drop");
  await model.undo();
  assert(model.getValue() === source, "Multi-file drop did not undo in one step");
  assert(drop([file]), "Second drop not accepted");
  detach();
  editor.dispose();
  host.replaceChildren();

  const root = createRoot(host);
  const render = live => flushSync(() => root.render(<MarkdownPreview project={project} path={path} groupId="g1"
    model={model} readingPosition={{ current: { path: "", line: 1 } }} view={{ key: path, live }} />));
  const key = (target, key, ctrlKey = false) => flushSync(() => target.dispatchEvent(
    new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true })));
  render(false);
  assert(!drop([file]), "Read mode intercepted files");
  for (const [width, theme] of [[340, "light"], [760, "dark"]]) {
    document.documentElement.dataset.mode = theme;
    host.style.width = width + "px";
    render(true);
    const pane = host.firstElementChild;
    const text = pane.querySelector("[data-md-text]").firstChild;
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    const point = { pointerId: 1, clientX: rect.left, clientY: rect.top + rect.height / 2 };
    startPathDrag({ ...point, button: 0, clientX: 0, clientY: 0, currentTarget: host, target: host },
      { panelId: "explorer", project, path: file, relativePath: "API [v1].pdf", folder: false, label: "PDF" });
    window.dispatchEvent(new PointerEvent("pointermove", point));
    assert(pane.hasAttribute("data-markdown-hover"), "No drop highlight");
    window.dispatchEvent(new PointerEvent("pointerup", point));
    assert(!pane.hasAttribute("data-markdown-hover"), "Stale drop highlight");
    await waitFor(() => pane.querySelector("a"), () => `No live link: ${model.getValue()}`);
    assert(model.getValue() === `Be${link}fore\r\nHere\r\nAfter`, `Wrong live offset or stale edit: ${model.getValue()}`);
    key(pane, "z", true);
    await waitFor(() => model.getValue() === source && !pane.querySelector("a"), () => "Live undo failed");
    key(pane, "Enter");
    const field = pane.querySelector("textarea");
    field.setSelectionRange(0, 0);
    const box = field.getBoundingClientRect();
    assert(drop([image, file + ".missing"], box.left + 1, box.top + 5), "No live field drop");
    await waitFor(() => pane.querySelector("img")?.naturalWidth === 37, () => `Local image did not render: ${model.getValue()}`);
    assert(model.getValue().startsWith(`![map #1 (${width === 340 ? 1 : 2}).svg](./assets/map%20%231%20%28`), `Collision not resolved: ${model.getValue()}`);
    assert(!model.getValue().includes("missing") && useToasts.getState().toasts.some(t => t.message.includes(".missing")), "Missing file did not report a partial failure");
    key(pane, "z", true);
    await waitFor(() => model.getValue() === source && !pane.querySelector("img"), () => "Image undo failed");
  }
  assert(drop([file], 100, 220), "No drop below document");
  await waitFor(() => host.querySelector("p + p a"), () => `Expected a new paragraph: ${model.getValue()}`);
  assert(model.getValue() === `${source}\r\n\r\n${link}`, "Drop below document changed last line");
  root.unmount();
  model.dispose();
  host.remove();
}
