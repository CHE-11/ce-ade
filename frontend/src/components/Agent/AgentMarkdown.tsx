import { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { openAppLink } from "../../lib/open-link";
import { relativeTo } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";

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

type Props = { id: string; source: string; project: string | null };

export const AgentMarkdown = memo(function AgentMarkdown({ id, source, project }: Props) {
  return (
    <div id={id} className="agent-markdown min-w-0 max-w-full wrap-break-word text-zinc-200 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto" style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}>
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]} components={buildComponents(id, project)}>
        {source}
      </Markdown>
    </div>
  );
});
