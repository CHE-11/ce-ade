import { remarkCompleted } from "../../lib/agent/markdown-cache";
import { Copy } from "lucide-react";
import { lazy, memo, Suspense, useEffect, useId, useMemo, useRef, useState, type ComponentPropsWithoutRef } from "react";
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { composerParts } from "../../lib/agent-mentions";
import { chatImageFile } from "../../lib/chat-images";
import { cn } from "../../lib/cn";
import { openAppLink } from "../../lib/open-link";
import { relativeTo } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { ChatImage } from "./ChatImage";
import { MentionChip } from "./MentionChip";

const FILE_REFERENCE = /^((?:[A-Za-z]:)?[\w@.\-/\\]+\.[A-Za-z0-9]{1,8})(?::(\d+)(?::(\d+))?)?$/;

// An image may be a file on this computer. `ChatImage` reads it, so the address never reaches the webview.
const SCHEMA = { ...defaultSchema, protocols: { ...defaultSchema.protocols, src: [...(defaultSchema.protocols?.src ?? []), "file"] } };
const urlTransform = (url: string, key: string) => key === "src" && /^file:/i.test(url) ? url : defaultUrlTransform(url);

function openReference(text: string, project: string | null) {
  const match = FILE_REFERENCE.exec(text.trim());
  if (!match || !project) return false;
  const raw = match[1];
  const relative = /^[A-Za-z]:|^\//.test(raw) ? relativeTo(project, raw) : raw.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!relative) return false;
  useEditor.getState().openFile(relative, { line: match[2] ? Number(match[2]) : undefined, column: match[3] ? Number(match[3]) : 1 });
  return true;
}

const MermaidDiagram = lazy(() => import("../Editor/MermaidDiagram").then(module => ({ default: module.MermaidDiagram })));
const codeButton = "inline-flex h-6 select-none items-center gap-1.5 rounded px-2 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sky-400";

type CodeBlockProps = ComponentPropsWithoutRef<"pre"> & ExtraProps;

function TranscriptCodeBlock(props: CodeBlockProps) {
  const code = props.node?.children[0];
  const text = code?.type === "element" && code.tagName === "code" && /(?:^|\s)language-mermaid(?:\s|$)/i.test(String(code.properties.className))
    ? code.children[0] : null;
  const diagram = text?.type === "text" && text.value.trim() ? text.value.replace(/\n$/, "") : undefined;
  return <CopyableCodeBlock {...props} diagram={diagram} />;
}

function CopyableCodeBlock({ node: _node, children, className, diagram, ...props }: CodeBlockProps & { diagram?: string }) {
  const id = `chat-code-${useId()}`;
  const code = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState("");
  const [showSource, setShowSource] = useState(false);
  const preview = diagram && !showSource;

  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 1500);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    if (!code.current) return;
    const text = (code.current.textContent ?? "").replace(/\n$/, "");
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied");
    } catch {
      setStatus("Copy failed");
    }
  }

  return (
    <div id={id} className="my-1.5 min-w-0 overflow-hidden rounded-md border border-zinc-800 bg-zinc-950">
      <div id={`${id}-toolbar`} className="flex justify-end gap-1 border-b border-zinc-800 bg-zinc-900 px-1 py-0.5">
        {diagram && (
          <button id={`${id}-toggle`} type="button" className={codeButton} onClick={() => setShowSource(value => !value)}
            title={preview ? "Show Mermaid source" : "Show Mermaid diagram"}>
            {preview ? "Source" : "Diagram"}
          </button>
        )}
        <button id={`${id}-copy`} type="button" title="Copy code" aria-label={status || "Copy code"} aria-live="polite" onClick={copy}
          className={codeButton}>
          <Copy id={`${id}-copy-icon`} size={12} aria-hidden="true" />
          {status || "Copy"}
        </button>
      </div>
      {preview && (
        <Suspense fallback={<div id={`${id}-loading`} className="p-3 text-xs text-zinc-400">Loading diagram…</div>}>
          <MermaidDiagram source={diagram} />
        </Suspense>
      )}
      <pre id={`${id}-text`} {...props} hidden={!!preview} ref={code} className={cn("m-0! rounded-none! border-0!", className)}>{children}</pre>
    </div>
  );
}

function buildComponents(id: string, project: string | null, copyCodeBlocks: boolean, renderMermaid: boolean, remote: boolean): Components {
  return {
    ...(copyCodeBlocks ? { pre: renderMermaid ? TranscriptCodeBlock : CopyableCodeBlock } : {}),
    img: ({ node: _node, src, ...props }) => remote ? (props.alt || "[Image on remote computer]") : typeof src === "string" && (/^file:/i.test(src) || chatImageFile(src, project))
      ? <ChatImage src={src} alt={props.alt} project={project} />
      : <img {...props} src={src} loading="lazy" decoding="async" />,
    span: ({ node, children, ...props }) => {
      const token = node?.properties.dataChatMention;
      const index = node?.properties.dataChatMentionIndex;
      return typeof token === "string" ? (
        <MentionChip id={`${id}-mention-${index}`} token={token} />
      ) : (
        <span {...props}>{children}</span>
      );
    },
    a: ({ node: _node, href, children, ...props }) => (
      <a
        {...props}
        id={`${id}-link-${href ?? ""}`.slice(0, 120)}
        href={href}
        title={href}
        onClick={(event) => {
          event.preventDefault();
          if (!href) return;
          if (/^https?:\/\//i.test(href)) void openAppLink(href).catch(() => undefined);
          else if (!openReference(href, project)) void navigator.clipboard.writeText(href);
        }}
      >
        {children}
      </a>
    ),
    code: ({ node: _node, className, children, ...props }) => {
      const text = String(children ?? "");
      const inline = !className && !text.includes("\n");
      if (project && inline && FILE_REFERENCE.test(text.trim()) && text.includes(".")) {
        return (
          <code
            {...props}
            className="cursor-pointer text-sky-300 hover:underline"
            title="Open file"
            onClick={() => openReference(text, project)}
          >
            {children}
          </code>
        );
      }
      return (
        <code {...props} className={className}>
          {children}
        </code>
      );
    },
  };
}

type MarkdownTree = Parameters<ReturnType<typeof rehypeSanitize>>[0];
type MarkdownElement = Extract<MarkdownTree["children"][number], { type: "element" }>;

function rehypeChatMentions() {
  return (tree: MarkdownTree) => {
    let mentionIndex = 0;

    function visit(parent: MarkdownTree | MarkdownElement) {
      for (let index = 0; index < parent.children.length; index++) {
        const child = parent.children[index];
        if (child.type === "element" && child.tagName !== "pre" && child.tagName !== "code" && child.tagName !== "a") {
          visit(child);
        }
        if (child.type !== "text" || !child.value.includes("@")) continue;

        const parts = composerParts(child.value, null).map((part): MarkdownElement | typeof child => {
          if (part.kind === "text") return { type: "text", value: part.text };
          return {
            type: "element",
            tagName: "span",
            properties: { dataChatMention: part.token, dataChatMentionIndex: mentionIndex++ },
            children: [],
          };
        });
        parent.children.splice(index, 1, ...parts);
        index += parts.length - 1;
      }
    }

    visit(tree);
  };
}

type Props = { id: string; source: string; remote?: boolean; project: string | null; user?: boolean; streaming?: boolean; copyCodeBlocks?: boolean; renderMermaid?: boolean };

export const AgentMarkdown = memo(function AgentMarkdown({ id, source, project, remote = false, user = false, streaming = false, copyCodeBlocks = false, renderMermaid = false }: Props) {
  const components = useMemo(() => buildComponents(id, project, copyCodeBlocks, renderMermaid && !streaming, remote), [id, project, copyCodeBlocks, renderMermaid, streaming, remote]);
  return (
    <div
      id={id}
      className={cn(
        "agent-markdown min-w-0 max-w-full wrap-anywhere text-left [&_pre]:max-w-full [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto",
        user ? "rounded-lg rounded-br-sm bg-sky-600/20 px-3 py-2 text-zinc-100 [&_p]:whitespace-pre-line" : "text-zinc-200",
      )}
      style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}
    >
      <Markdown remarkPlugins={streaming ? [remarkGfm] : [remarkGfm, remarkCompleted]} rehypePlugins={user ? [[rehypeSanitize, SCHEMA], rehypeChatMentions] : [[rehypeSanitize, SCHEMA]]} urlTransform={urlTransform} components={components}>
        {source}
      </Markdown>
    </div>
  );
});
