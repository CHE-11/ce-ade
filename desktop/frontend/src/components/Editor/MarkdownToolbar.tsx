import { BookOpen, FilePenLine, ListTree, Pencil, X } from "lucide-react";
import type { editor } from "monaco-editor";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { cn } from "../../lib/cn";
import { markdownOutline } from "../../lib/markdown-sections";
import { markdownFrontMatter } from "../../lib/markdown-selection";

const modes = [
  { value: "edit", label: "Edit", icon: Pencil },
  { value: "read", label: "Read", icon: BookOpen },
  { value: "live", label: "Live Preview", icon: FilePenLine },
] as const;
export type MarkdownMode = typeof modes[number]["value"];

type ToolbarProps = {
  groupId: string;
  mode: MarkdownMode;
  onMode: (mode: MarkdownMode) => void;
  tocOpen: boolean;
  onToggleToc: () => void;
};

export function MarkdownToolbar({ groupId, mode, onMode, tocOpen, onToggleToc }: ToolbarProps) {
  const id = "markdown-" + groupId;
  return (
    <>
      <div id={id + "-modes"} role="radiogroup" aria-label="Markdown mode"
        className="flex h-7 items-center gap-0.5 rounded-md bg-zinc-950/50 p-0.5 ring-1 ring-inset ring-zinc-800">
        {modes.map(({ value, label, icon: Icon }) => (
          <label id={id + "-" + value + "-label"} key={value} title={label}
            className={cn("flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 font-medium whitespace-nowrap has-focus-visible:outline-1 has-focus-visible:outline-sky-400",
              mode === value ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200")}>
            <input id={id + "-" + value} className="sr-only" type="radio" name={id + "-mode"}
              aria-label={label} checked={mode === value} onChange={() => onMode(value)} />
            <Icon id={id + "-" + value + "-icon"} size={13} aria-hidden />
          </label>
        ))}
      </div>
      <button id={id + "-toc-toggle"} type="button" title="Table of contents" aria-label="Table of contents"
        aria-expanded={tocOpen} aria-controls={tocOpen ? id + "-toc" : undefined} onClick={onToggleToc}
        className={cn("flex h-7 items-center gap-1 rounded px-1.5 hover:bg-zinc-800 focus-visible:outline-sky-400",
          tocOpen ? "bg-zinc-800 text-sky-300" : "text-zinc-400 hover:text-zinc-100")}>
        <ListTree id={id + "-toc-icon"} size={14} aria-hidden />
        <span id={id + "-toc-label"} className="hidden @[30rem]:inline">TOC</span>
      </button>
    </>
  );
}

type TocProps = {
  groupId: string;
  model: editor.ITextModel;
  onJump: (line: number) => void;
  onClose: () => void;
};

export const MarkdownToc = memo(function MarkdownToc({ groupId, model, onJump, onClose }: TocProps) {
  const id = "markdown-" + groupId + "-toc";
  const panel = useRef<HTMLElement>(null);
  const [source, setSource] = useState(() => model.getValue());
  useEffect(() => {
    let timer: number | undefined;
    const listener = model.onDidChangeContent(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!model.isDisposed()) setSource(model.getValue());
      }, 120);
    });
    return () => {
      listener.dispose();
      window.clearTimeout(timer);
    };
  }, [model]);

  const close = useCallback(() => {
    onClose();
    document.getElementById(id + "-toggle")?.focus({ preventScroll: true });
  }, [id, onClose]);

  useEffect(() => {
    const toggle = document.getElementById(id + "-toggle");
    function outside(event: PointerEvent) {
      const path = event.composedPath();
      // Let the toggle's click close the panel exactly once, including icon clicks.
      if (panel.current && path.includes(panel.current)) return;
      if (toggle && path.includes(toggle)) return;
      onClose();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [id, close, onClose]);

  return (
    <nav id={id} ref={panel} aria-labelledby={id + "-title"}
      className="absolute top-12 right-3 z-20 flex max-h-[calc(100%-4rem)] w-64 max-w-[calc(100%-1.5rem)] flex-col rounded-lg border border-zinc-700/70 bg-zinc-900 text-xs shadow-lg">
      <div id={id + "-header"} className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 pr-1.5 pl-3">
        <h2 id={id + "-title"} className="font-medium text-zinc-200">Table of contents</h2>
        <button id={id + "-close"} type="button" aria-label="Close table of contents" title="Close (Esc)" onClick={close}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
          <X id={id + "-close-icon"} size={14} />
        </button>
      </div>
      <ol id={id + "-list"} className="peer overflow-y-auto overscroll-contain p-1 empty:hidden">
        <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, rehypeSanitize, markdownOutline]} components={{
          li: ({ node, children }) => {
            const line = Number(node?.properties["data-line"]);
            const depth = Number(node?.properties["data-depth"]);
            const item = id + "-" + line;
            return (
              <li id={item}>
                <button id={item + "-jump"} type="button" title={String(children)} onClick={() => onJump(line)}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  className={cn("block w-full truncate rounded py-1.5 pr-2 text-left hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-400",
                    depth ? "text-zinc-400" : "font-medium text-zinc-200")}>
                  {children}
                </button>
              </li>
            );
          },
        }}>{markdownFrontMatter(source)?.body ?? source}</Markdown>
      </ol>
      <p id={id + "-empty"} className="hidden px-3 py-4 text-zinc-400 peer-empty:block">Add a Markdown heading to see it here.</p>
    </nav>
  );
});
