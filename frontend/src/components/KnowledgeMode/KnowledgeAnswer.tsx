import { memo, useContext, useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { checkCitation } from "@/lib/knowledge-context";
import { knowledgeUrlTransform, remarkWikiLinks } from "@/lib/knowledge-markdown";
import { parseWikiHref } from "@/lib/knowledge-wiki";
import { OpenKnowledgeLink } from "./KnowledgeLinkDialog";

/** Looks up what an answer cites. */
export type VaultLinks = {
  resolve: (target: string) => string | null;
  headings: (path: string) => readonly string[];
  open: (path: string, heading: string) => void;
};

type Props = { id: string; text: string; links: VaultLinks; onError: (message: string) => void };

/** Assistant text whose `[[path#heading]]` citations open the note, or say that they do not exist. */
export const KnowledgeAnswer = memo(function KnowledgeAnswer({ id, text, links, onError }: Props) {
  const openExternalLink = useContext(OpenKnowledgeLink);
  const components = useMemo<Components>(() => ({
    a: ({ node: _node, href, children, ...props }) => {
      const wiki = href ? parseWikiHref(href) : null;
      if (!wiki) {
        return <a {...props} id={`${id}-link-${href ?? ""}`.slice(0, 120)} href={href} title={href} className="text-sky-400 hover:underline" onClick={event => {
          event.preventDefault();
          if (href) void openExternalLink(href).catch(reason => onError(String(reason)));
        }}>{children}</a>;
      }
      const cited = checkCitation(wiki.target, wiki.heading, links.resolve, links.headings);
      const linkId = `${id}-cite-${wiki.target}-${wiki.heading}`.replace(/\s+/g, "-").slice(0, 120);
      const { path } = cited;
      if (!path) {
        return <span id={linkId} className="text-amber-300" title="This note is not in the vault.">{children}<span id={linkId + "-missing"} className="ml-1 text-[10px]">(note not found)</span></span>;
      }
      return (
        <button id={linkId} type="button" title={path + (wiki.heading ? " > " + wiki.heading : "")} className="cursor-pointer text-left text-sky-400 hover:underline focus-visible:outline focus-visible:outline-sky-400" onClick={() => links.open(path, cited.headingFound ? wiki.heading : "")}>
          {children}
          {!cited.headingFound && <span id={linkId + "-missing"} className="ml-1 text-[10px] text-amber-300">(heading not found)</span>}
        </button>
      );
    },
  }), [id, links, onError, openExternalLink]);
  // An embed would put a whole note inside the answer. A link to it is enough.
  const source = text.replaceAll("![[", "[[");
  return (
    <div id={id} className="agent-markdown min-w-0 max-w-full wrap-anywhere text-left text-zinc-200 [&_pre]:max-w-full [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto" style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}>
      <Markdown remarkPlugins={[remarkGfm, remarkWikiLinks]} urlTransform={knowledgeUrlTransform} components={components}>{source}</Markdown>
    </div>
  );
});
