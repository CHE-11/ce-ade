import type { Components } from "react-markdown";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openGithubUrl } from "@/lib/git-client";
import { DOC_PAGES, type DocPage } from "./catalog";

type Props = {
  doc: DocPage;
  onOpen: (id: string, heading: string | null) => void;
};

export function DocsMarkdown({ doc, onOpen }: Props) {
  return (
    <div id={`docs-body-${doc.id}`} className="text-sm leading-relaxed wrap-break-word text-zinc-200">
      <Markdown remarkPlugins={[remarkGfm]} components={buildComponents(doc, onOpen)}>
        {doc.body}
      </Markdown>
    </div>
  );
}

function buildComponents(doc: DocPage, onOpen: (id: string, heading: string | null) => void): Components {
  const counts = { 1: 0, 2: 0, 3: 0, n: 0 };
  const nextId = (part: string) => {
    counts.n += 1;
    return `docs-${doc.id}-${part}-${counts.n}`;
  };
  const takeHeading = (level: 1 | 2 | 3) => {
    const heading = doc.headings.filter((item) => item.level === level)[counts[level]];
    counts[level] += 1;
    if (!heading) return { id: nextId(`h${level}`), "data-docs-heading": undefined, "data-docs-level": undefined };
    return {
      id: `docs-heading-${doc.id}-${heading.id}`,
      "data-docs-heading": heading.id,
      "data-docs-level": level,
    };
  };

  return {
    h1: ({ node: _node, children }) => {
      const heading = takeHeading(1);
      return (
        <h1 id={heading.id} data-docs-heading={heading["data-docs-heading"]} data-docs-level={heading["data-docs-level"]} className="mt-0 mb-3 scroll-mt-6 text-2xl font-semibold text-zinc-50">
          {children}
        </h1>
      );
    },
    h2: ({ node: _node, children }) => {
      const heading = takeHeading(2);
      return (
        <h2 id={heading.id} data-docs-heading={heading["data-docs-heading"]} data-docs-level={heading["data-docs-level"]} className="mt-8 mb-2 scroll-mt-6 border-b border-zinc-800 pb-1 text-lg font-semibold text-zinc-100">
          {children}
        </h2>
      );
    },
    h3: ({ node: _node, children }) => {
      const heading = takeHeading(3);
      return (
        <h3 id={heading.id} data-docs-heading={heading["data-docs-heading"]} data-docs-level={heading["data-docs-level"]} className="mt-6 mb-2 scroll-mt-6 text-base font-semibold text-zinc-100">
          {children}
        </h3>
      );
    },
    h4: ({ node: _node, children }) => (
      <h4 id={nextId("h4")} className="mt-4 mb-1 text-sm font-semibold text-zinc-100">
        {children}
      </h4>
    ),
    p: ({ node: _node, children }) => (
      <p id={nextId("p")} className="my-2 first:mt-0 last:mb-0">
        {children}
      </p>
    ),
    ul: ({ node: _node, children }) => (
      <ul id={nextId("ul")} className="my-2 list-disc pl-6">
        {children}
      </ul>
    ),
    ol: ({ node: _node, children }) => (
      <ol id={nextId("ol")} className="my-2 list-decimal pl-6">
        {children}
      </ol>
    ),
    li: ({ node: _node, children }) => (
      <li id={nextId("li")} className="my-0.5">
        {children}
      </li>
    ),
    a: ({ node: _node, href, children }) => (
      <a
        id={nextId("link")}
        href={href}
        className="text-sky-400 underline decoration-sky-400/40 underline-offset-2 hover:text-sky-300"
        onClick={(event) => {
          if (href && openHref(href, doc.id, onOpen)) event.preventDefault();
        }}
      >
        {children}
      </a>
    ),
    blockquote: ({ node: _node, children }) => (
      <blockquote id={nextId("quote")} className="my-2 border-l-4 border-zinc-700 pl-3 text-zinc-400">
        {children}
      </blockquote>
    ),
    pre: ({ node: _node, children }) => (
      <pre id={nextId("pre")} className="my-3 overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
        {children}
      </pre>
    ),
    code: ({ node: _node, className, children }) => {
      const block = Boolean(className);
      return (
        <code id={nextId("code")} className={block ? className : "rounded bg-zinc-800 px-1 py-0.5 font-mono text-[0.85em] text-zinc-100"}>
          {children}
        </code>
      );
    },
    table: ({ node: _node, children }) => (
      <div id={nextId("table-wrap")} className="my-3 overflow-x-auto">
        <table id={nextId("table")} className="border-collapse text-xs">
          {children}
        </table>
      </div>
    ),
    th: ({ node: _node, children }) => (
      <th id={nextId("th")} className="border border-zinc-700 bg-zinc-900 px-2 py-1 text-left font-semibold">
        {children}
      </th>
    ),
    td: ({ node: _node, children }) => (
      <td id={nextId("td")} className="border border-zinc-700 px-2 py-1">
        {children}
      </td>
    ),
    hr: ({ node: _node }) => <hr id={nextId("hr")} className="my-6 border-zinc-800" />,
    strong: ({ node: _node, children }) => (
      <strong id={nextId("strong")} className="font-semibold text-zinc-100">
        {children}
      </strong>
    ),
  };
}

function openHref(href: string, docId: string, onOpen: (id: string, heading: string | null) => void) {
  let path = href;
  let hash = "";
  const hashAt = href.indexOf("#");
  if (hashAt >= 0) {
    path = href.slice(0, hashAt);
    hash = decodeURIComponent(href.slice(hashAt + 1));
  }
  if (!path) {
    onOpen(docId, hash || null);
    return true;
  }
  const file = path.split(/[/\\]/).pop() ?? path;
  const id = file.replace(/\.mdx$/i, "");
  if (file.toLowerCase().endsWith(".mdx") && DOC_PAGES.some((page) => page.id === id)) {
    onOpen(id, hash || null);
    return true;
  }
  if (href.startsWith("https://github.com/")) {
    void openGithubUrl(href).catch(() => undefined);
    return true;
  }
  if (/^https?:\/\//i.test(href)) {
    window.open(href, "_blank", "noopener,noreferrer");
    return true;
  }
  return false;
}
