import { remarkCompleted } from "../../lib/agent/markdown-cache";
import { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { composerParts } from "../../lib/agent-mentions";
import { cn } from "../../lib/cn";
import { openAppLink } from "../../lib/open-link";
import { relativeTo } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { MentionChip } from "./MentionChip";

const FILE_REFERENCE = /^((?:[A-Za-z]:)?[\w@.\-/\\]+\.[A-Za-z0-9]{1,8})(?::(\d+)(?::(\d+))?)?$/;

function openReference(text: string, project: string | null) {
  const match = FILE_REFERENCE.exec(text.trim());
  if (!match || !project) return false;
  const raw = match[1];
  const relative = /^[A-Za-z]:|^\//.test(raw) ? relativeTo(project, raw) : raw.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!relative) return false;
  useEditor.getState().openFile(relative, { line: match[2] ? Number(match[2]) : undefined, column: match[3] ? Number(match[3]) : 1 });
  return true;
}

function buildComponents(id: string, project: string | null): Components {
  return {
    img: ({ node: _node, ...props }) => <img {...props} loading="lazy" decoding="async" />,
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
      if (inline && FILE_REFERENCE.test(text.trim()) && text.includes(".")) {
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

type Props = { id: string; source: string; project: string | null; user?: boolean; streaming?: boolean };

export const AgentMarkdown = memo(function AgentMarkdown({ id, source, project, user = false, streaming = false }: Props) {
  return (
    <div
      id={id}
      className={cn(
        "agent-markdown min-w-0 max-w-full wrap-anywhere text-left [&_pre]:max-w-full [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto",
        user ? "rounded-lg rounded-br-sm bg-sky-600/20 px-3 py-2 text-zinc-100 [&_p]:whitespace-pre-line" : "text-zinc-200",
      )}
      style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}
    >
      <Markdown remarkPlugins={streaming ? [remarkGfm] : [remarkGfm, remarkCompleted]} rehypePlugins={user ? [rehypeSanitize, rehypeChatMentions] : [rehypeSanitize]} components={buildComponents(id, project)}>
        {source}
      </Markdown>
    </div>
  );
});
