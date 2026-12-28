import { Children, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import type { Components } from "react-markdown";
import Markdown, { defaultUrlTransform } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { cn } from "../../../lib/cn";
import { markdownSections } from "../../../lib/markdown-sections";
import { MermaidDiagram } from "../../Editor/MermaidDiagram";

type PullRequestMarkdownProps = {
  id: string;
  source: string;
  className?: string;
  onOpenUrl: (url: string) => void;
  editorSection?: Components["section"];
  followLinks?: boolean;
  wikiLinks?: boolean;
  remarkPlugins?: NonNullable<ComponentProps<typeof Markdown>["remarkPlugins"]>;
  rehypePlugins?: NonNullable<ComponentProps<typeof Markdown>["rehypePlugins"]>;
  components?: Components;
};

const WIKI_SCHEMA = {
  ...defaultSchema,
  protocols: { ...defaultSchema.protocols, href: [...(defaultSchema.protocols?.href ?? []), "knowledge-wiki"] },
  tagNames: [...(defaultSchema.tagNames ?? []), "div", "span", "aside"],
  attributes: {
    ...defaultSchema.attributes,
    div: [...(defaultSchema.attributes?.div ?? []), "dataWikiEmbed", "dataWikiHeading", "dataMdStart", "dataMdEnd"],
    span: [...(defaultSchema.attributes?.span ?? []), "dataWikiTag", "dataVaultComponent"],
    aside: [...(defaultSchema.attributes?.aside ?? []), "dataCallout", "dataCalloutFold", "dataCalloutTitle"],
  },
};

// Keep parent types stable so nested images and MDX frames survive preview updates.
const baseComponents: Components = {
  h1: ({ node: _node, ...props }) => <h1 {...props} className="mt-4 mb-2 border-b border-zinc-800 pb-1 text-xl font-semibold text-zinc-100 first:mt-0" />,
  h2: ({ node: _node, ...props }) => <h2 {...props} className="mt-4 mb-2 border-b border-zinc-800 pb-1 text-lg font-semibold text-zinc-100 first:mt-0" />,
  h3: ({ node: _node, ...props }) => <h3 {...props} className="mt-3 mb-2 text-base font-semibold text-zinc-100 first:mt-0" />,
  h4: ({ node: _node, ...props }) => <h4 {...props} className="mt-3 mb-1 text-sm font-semibold text-zinc-100 first:mt-0" />,
  h5: ({ node: _node, ...props }) => <h5 {...props} className="mt-3 mb-1 text-sm font-semibold text-zinc-200 first:mt-0" />,
  h6: ({ node: _node, ...props }) => <h6 {...props} className="mt-3 mb-1 text-xs font-semibold text-zinc-400 first:mt-0" />,
  p: ({ node: _node, ...props }) => <p {...props} className="my-2 first:mt-0 last:mb-0" />,
  ul: ({ node: _node, ...props }) => <ul {...props} className="my-2 list-disc pl-6" />,
  ol: ({ node: _node, ...props }) => <ol {...props} className="my-2 list-decimal pl-6" />,
  li: ({ node: _node, ...props }) => <li {...props} className="my-0.5" />,
  blockquote: ({ node: _node, ...props }) => <blockquote {...props} className="my-2 border-l-4 border-zinc-700 pl-3 text-zinc-400" />,
  hr: ({ node: _node, ...props }) => <hr {...props} className="my-4 border-zinc-800" />,
  pre: ({ node: _node, children, ref: _ref, ...props }) => {
    const code = Children.toArray(children).find((child): child is ReactElement<{ className?: string; children?: ReactNode }> =>
      isValidElement(child));
    const className = code?.props.className ?? "";
    const source = typeof code?.props.children === "string" ? code.props.children : "";
    if (/\blanguage-mermaid\b/.test(className) && source.trim()) {
      const mdProps = props as unknown as Record<string, unknown>;
      return (
        <div
          id={typeof mdProps.id === "string" ? mdProps.id : undefined}
          data-md-start={mdProps["data-md-start"]}
          data-md-end={mdProps["data-md-end"]}
          className="my-2"
        >
          <MermaidDiagram source={source} />
        </div>
      );
    }
    return <pre {...props} className="my-2 overflow-x-auto rounded-md bg-zinc-950 p-3 font-mono text-xs [&>code]:bg-transparent [&>code]:p-0">{children}</pre>;
  },
  code: ({ node: _node, ...props }) => <code {...props} className={cn("rounded bg-zinc-800 px-1 py-0.5 font-mono text-[0.85em]", props.className)} />,
  table: ({ node: _node, ...props }) => (
    <div className="my-2 overflow-x-auto">
      <table {...props} className="border-collapse text-xs" />
    </div>
  ),
  th: ({ node: _node, ...props }) => <th {...props} className="border border-zinc-700 bg-zinc-900 px-2 py-1 text-left font-semibold" />,
  td: ({ node: _node, ...props }) => <td {...props} className="border border-zinc-700 px-2 py-1" />,
  img: ({ node: _node, ...props }) => <img {...props} className="inline max-w-full" />,
  details: ({ node: _node, ...props }) => <details {...props} className="my-2 rounded-md border border-zinc-800 px-3 py-1.5" />,
  summary: ({ node: _node, ...props }) => <summary {...props} className="cursor-pointer text-zinc-300 select-none" />,
  input: ({ node: _node, ...props }) => <input {...props} className="mr-1.5 align-middle" disabled />,
};

function buildComponents(onOpenUrl: (url: string) => void, editorSection?: Components["section"], followLinks = false, extra?: Components): Components {
  return {
    ...baseComponents,
    section: editorSection,
    a: ({ node: _node, href, children, ...props }) => (
      <a
        {...props}
        href={href}
        className="text-sky-400 hover:text-sky-300 hover:underline"
        onClick={(event) => {
          event.preventDefault();
          if (href && (followLinks || editorSection || /^https?:\/\//i.test(href))) onOpenUrl(href);
        }}
      >
        {children}
      </a>
    ),
    ...extra,
  };
}

export function PullRequestMarkdown({ id, source, className, onOpenUrl, editorSection, followLinks, wikiLinks, remarkPlugins, rehypePlugins, components }: PullRequestMarkdownProps) {
  const sanitize: [typeof rehypeSanitize, typeof WIKI_SCHEMA] | typeof rehypeSanitize = wikiLinks ? [rehypeSanitize, WIKI_SCHEMA] : rehypeSanitize;
  return (
    <div id={id} className={cn("text-sm wrap-break-word text-zinc-200", className)}>
      <Markdown
        remarkPlugins={[remarkGfm, ...(remarkPlugins ?? [])]}
        rehypePlugins={[rehypeRaw, sanitize, ...(rehypePlugins ?? []), ...(editorSection ? [markdownSections] : [])]}
        urlTransform={wikiLinks ? url => url.startsWith("knowledge-wiki:") ? url : defaultUrlTransform(url) : undefined}
        components={buildComponents(onOpenUrl, editorSection, followLinks, components)}
      >
        {source}
      </Markdown>
    </div>
  );
}
