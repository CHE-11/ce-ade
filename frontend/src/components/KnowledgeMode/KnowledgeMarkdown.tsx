import { VaultFiles } from "./VaultFiles";
import { ImageDocument, KnowledgeImage, type EditImage } from "./KnowledgeImage";
import { useVaultComponents, VaultComponent } from "./VaultComponent";
import { createContext, useContext, useRef } from "react";
import { flushSync } from "react-dom";
import type { Components } from "react-markdown";
import { PullRequestMarkdown } from "../Panels/PullRequestsPanel/PullRequestMarkdown";
import { MarkdownFolds, MarkdownSection } from "../Editor/MarkdownSection";
import { knowledgeToc, noteToc, revealTocHeading } from "@/lib/knowledge-toc";
import { fieldValue, runDataviewQuery } from "@/lib/knowledge-dataview";
import type { VaultNote } from "@/lib/knowledge-index";
import { remarkCallouts, remarkWikiLinks, replaceInlineQueries } from "@/lib/knowledge-markdown";
import { joinPath, projectKey, relativeTo } from "@/lib/paths";
import { aliasIndex, extractTasks, resolveWikiLink, slashPath, splitFrontmatter } from "@/lib/knowledge-wiki";
import { cn } from "@/lib/cn";

type Props = {
  id: string;
  path: string;
  text: string;
  notes: VaultNote[];
  showFrontmatter: boolean;
  showUnresolvedLinks: boolean;
  documentStart?: boolean;
  draft?: string;
  finishEdit?: () => void;
  hoverPreview?: boolean;
  onOpenUrl: (href: string) => void;
  onOpenPath: (path: string, heading?: string) => void;
  onCreateNote: (name: string) => void;
  onToggleTask?: (line: number) => void;
  onEditImage?: EditImage;
  onHoverNote?: (note: VaultNote | null, x: number, y: number, open?: boolean) => void;
  onHoverTag?: (tag: string | null, x: number, y: number, open?: boolean) => void;
};

function useMarkdownDocument(props: Props) {
  const { path, text, notes, documentStart = true, draft = text, hoverPreview = true } = props;
  const files = useContext(VaultFiles);
  const folds = useContext(MarkdownFolds);
  const root = useRef<HTMLDivElement>(null);
  const relative = notes.find(note => projectKey(note.absolute) === projectKey(path))?.path ?? relativeTo(files.root, path) ?? slashPath(path);
  const catalog = [...notes.map(note => note.path), ...files.paths];
  const aliases = aliasIndex(notes);
  const current = notes.find(note => note.path === relative) ?? null;
  const frontmatter = documentStart ? splitFrontmatter(text) : null;
  const toc = frontmatter && noteToc(frontmatter.yaml);
  const rawSource = frontmatter?.body ?? text;
  // The edit range includes both delimiter lines, even though preview only shows the YAML.
  const lineOffset = frontmatter ? frontmatter.yaml.split("\n").length + 2 : 0;
  const source = current ? replaceInlineQueries(rawSource, expr => fieldValue(current, expr, current)) : rawSource;
  const preview = useVaultComponents(path, source, draft);
  const tasks = extractTasks(text);
  return { ...props, draft, hoverPreview, files, folds, root, relative, catalog, aliases, current, frontmatter, toc, rawSource, lineOffset, preview, tasks };
}

// React uses renderer identity to reconcile Markdown. Keep the types fixed and
// read current data and callbacks from the nearest note or live fragment.
const MarkdownDocument = createContext<ReturnType<typeof useMarkdownDocument> | null>(null);
const components: Components = {
  img: KnowledgeImage,
  a: function KnowledgeLink({ node, href, children, ...props }) {
    const { id, relative, catalog, aliases, notes, showUnresolvedLinks, hoverPreview, onHoverNote, onOpenUrl, finishEdit, root, folds } = useContext(MarkdownDocument)!;
    const target = node?.properties["data-toc-target"];
    if (typeof target === "string") {
      return (
        <a id={target + "-link"} href={href} className="text-sky-400 hover:underline focus-visible:outline-1 focus-visible:outline-sky-400"
          onClick={event => {
            event.preventDefault();
            // Reunite the live fragments before looking up a body-relative line.
            if (finishEdit) flushSync(finishEdit);
            revealTocHeading(
              () => root.current?.querySelector<HTMLElement>("#" + CSS.escape(target)) ?? null,
              lines => flushSync(() => lines.forEach(line => folds?.toggle(line))),
            );
          }}>{children}</a>
      );
    }
    const missing = Boolean(href?.startsWith("knowledge-wiki:") && !resolveWikiLink(relative, new URLSearchParams(href.slice("knowledge-wiki:".length)).get("target") ?? "", catalog, aliases));
    if (missing && !showUnresolvedLinks) return <span id={id + "-plain-link"}>{children}</span>;
    return (
      <a
        {...props}
        id={typeof props.id === "string" ? props.id : undefined}
        href={href}
        className={cn("hover:underline", missing ? "text-amber-300" : "text-sky-400 hover:text-sky-300")}
        onMouseEnter={event => {
          if (!hoverPreview || !href?.startsWith("knowledge-wiki:")) return;
          const target = new URLSearchParams(href.slice("knowledge-wiki:".length)).get("target") ?? "";
          const resolved = resolveWikiLink(relative, target, catalog, aliases);
          onHoverNote?.(notes.find(note => note.path === resolved) ?? null, event.clientX, event.clientY, event.ctrlKey || event.metaKey);
        }}
        onMouseMove={event => {
          if (!hoverPreview || !(event.ctrlKey || event.metaKey) || !href?.startsWith("knowledge-wiki:")) return;
          const target = new URLSearchParams(href.slice("knowledge-wiki:".length)).get("target") ?? "";
          const resolved = resolveWikiLink(relative, target, catalog, aliases);
          onHoverNote?.(notes.find(note => note.path === resolved) ?? null, event.clientX, event.clientY, true);
        }}
        onMouseLeave={() => onHoverNote?.(null, 0, 0)}
        onClick={event => {
          event.preventDefault();
          if (href) onOpenUrl(href);
        }}
      >
        {children}
      </a>
    );
  },
  span: function KnowledgeSpan({ node, children, ...props }) {
    const { id, preview, hoverPreview, onHoverTag } = useContext(MarkdownDocument)!;
    const index = node?.properties?.dataVaultComponent;
    const component = typeof index === "string" ? preview.tags[Number(index)] : undefined;
    if (component) return <VaultComponent id={id + "-component-" + index} tag={component} />;
    const tag = node?.properties?.dataWikiTag;
    if (typeof tag !== "string") return <span {...props}>{children}</span>;
    return (
      <span
        {...props}
        id={id + "-tag-" + tag}
        className="cursor-pointer text-sky-300 hover:underline"
        onMouseEnter={event => hoverPreview && onHoverTag?.(tag, event.clientX, event.clientY, event.ctrlKey || event.metaKey)}
        onMouseMove={event => hoverPreview && (event.ctrlKey || event.metaKey) && onHoverTag?.(tag, event.clientX, event.clientY, true)}
        onMouseLeave={() => onHoverTag?.(null, 0, 0)}
        onClick={event => {
          if (event.ctrlKey || event.metaKey) onHoverTag?.(tag, event.clientX, event.clientY, true);
        }}
      >
        {children}
      </span>
    );
  },
  blockquote: function KnowledgeBlockquote({ node: _node, children, ...props }) {
    const { id } = useContext(MarkdownDocument)!;
    const textValue = String(children ?? "");
    const match = /\[!([A-Za-z0-9_-]+)\]/.exec(textValue);
    if (!match) return <blockquote {...props} className="my-2 border-l-4 border-zinc-700 pl-3 text-zinc-400">{children}</blockquote>;
    return (
      <aside id={id + "-callout-" + match[1]} className="my-2 rounded-md border border-zinc-700 bg-zinc-950/50 px-3 py-2">
        <p id={id + "-callout-title-" + match[1]} className="mb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-400">{match[1]}</p>
        <div id={id + "-callout-body-" + match[1]}>{children}</div>
      </aside>
    );
  },
  input: function KnowledgeInput({ node: _node, ...props }) {
    const { tasks, onToggleTask } = useContext(MarkdownDocument)!;
    if (props.type !== "checkbox") return <input {...props} className="mr-1.5 align-middle" disabled />;
    return (
      <input
        {...props}
        className="mr-1.5 align-middle"
        disabled={!onToggleTask}
        onClick={event => {
          if (!onToggleTask) return;
          event.preventDefault();
          const root = (event.currentTarget.closest("[id]")?.parentElement ?? document).querySelectorAll("input[type=checkbox]");
          const index = Array.from(root).indexOf(event.currentTarget);
          const task = tasks[index];
          if (task) onToggleTask(task.line);
        }}
      />
    );
  },
  div: function KnowledgeEmbed({ node, children, ...props }) {
    const { id, files, relative, catalog, aliases, notes, onOpenPath, onCreateNote, showUnresolvedLinks, hoverPreview, onOpenUrl, onToggleTask, onHoverNote, onHoverTag } = useContext(MarkdownDocument)!;
    const target = node?.properties?.dataWikiEmbed;
    if (typeof target !== "string") return <div {...props}>{children}</div>;
    const heading = typeof node?.properties?.dataWikiHeading === "string" ? node.properties.dataWikiHeading : "";
    const resolved = resolveWikiLink(relative, target, catalog, aliases);
    const note = notes.find(item => item.path === resolved);
    const embedId = id + "-embed-" + target;
    if (!note && resolved && files.paths.includes(resolved)) {
      return <button id={embedId} type="button" className="text-sky-400 hover:underline" onClick={() => onOpenPath(joinPath(files.root, resolved))}>{target}</button>;
    }
    if (!note) {
      return (
        <button id={embedId} type="button" className="my-2 text-sm text-amber-300 hover:underline" onClick={() => onCreateNote(target)}>
          Create {target}
        </button>
      );
    }
    return (
      <section id={embedId} className="my-3 rounded border border-zinc-800 bg-zinc-950/40 p-3">
        <button id={embedId + "-title"} type="button" className="mb-2 text-xs text-sky-300 hover:underline" onClick={() => onOpenPath(note.absolute, heading)}>
          {note.title}
        </button>
        <KnowledgeMarkdown id={embedId + "-body"} path={note.absolute} text={note.text} notes={notes} showFrontmatter={false} showUnresolvedLinks={showUnresolvedLinks} documentStart hoverPreview={hoverPreview} onOpenUrl={onOpenUrl} onOpenPath={onOpenPath} onCreateNote={onCreateNote} onToggleTask={onToggleTask} onHoverNote={onHoverNote} onHoverTag={onHoverTag} />
      </section>
    );
  },
  pre: function KnowledgeCodeBlock({ node: _node, children, ...props }) {
    const { id, notes, current, onOpenPath } = useContext(MarkdownDocument)!;
    const code = Array.isArray(children) ? children[0] : children;
    const className = code && typeof code === "object" && "props" in code ? String((code as { props?: { className?: string } }).props?.className ?? "") : "";
    const query = code && typeof code === "object" && "props" in code ? String((code as { props?: { children?: string } }).props?.children ?? "") : "";
    if (/\blanguage-dataview\b/.test(className)) {
      return <DataviewBlock id={id + "-dataview"} result={runDataviewQuery(query.replace(/\n$/, ""), notes, current)} onOpenPath={onOpenPath} />;
    }
    return <pre {...props} className="my-2 overflow-x-auto rounded-md bg-zinc-950 p-3 font-mono [&>code]:bg-transparent [&>code]:p-0">{children}</pre>;
  },
};

export function KnowledgeMarkdown(props: Props) {
  const document = useMarkdownDocument(props);
  const { id, showFrontmatter, draft, finishEdit, onOpenUrl, onOpenPath, onEditImage, root, relative, frontmatter, toc, rawSource, lineOffset, preview } = document;
  const markdownClass = cn(
    "text-[1em] leading-[inherit] [&_p[data-md-start]+p]:mt-[1lh]",
    "[&_h1]:text-[1.43em] [&_h2]:text-[1.29em] [&_h3]:text-[1.14em]",
    "[&_h4]:text-[1em] [&_h5]:text-[1em] [&_h6]:text-[0.86em] [&_table]:text-[0.86em]",
  );

  return (
    <MarkdownDocument.Provider value={document}>
      <div id={id + "-document"} ref={root} data-offset={lineOffset || undefined}>
        {showFrontmatter && frontmatter && (
          <pre id={id + "-frontmatter"} data-offset={0} data-md-start={1} data-md-end={lineOffset} className="mb-3 overflow-x-auto rounded border border-zinc-800 bg-zinc-950 p-3 font-mono text-[0.85em] text-zinc-400">{frontmatter.yaml}</pre>
        )}
        {frontmatter && toc && finishEdit && (
          <PullRequestMarkdown
            id={id + "-outline"}
            className={markdownClass}
            source={draft.slice(frontmatter.end)}
            wikiLinks
            remarkPlugins={[remarkWikiLinks, remarkCallouts]}
            rehypePlugins={[[knowledgeToc, { id, toc, outlineOnly: true }]]}
            components={components}
            onOpenUrl={onOpenUrl}
          />
        )}
        {preview.error && <p id={id + "-component-error"} role="alert" className="my-2 text-sm text-amber-400">MDX preview: {preview.error}</p>}
        <ImageDocument.Provider value={{
          id, from: relative, markdown: preview.markdown, original: rawSource,
          offset: frontmatter?.end ?? 0, edit: onEditImage, open: onOpenPath,
        }}>
          <PullRequestMarkdown
            id={id + "-markdown"}
            className={markdownClass}
            rehypePlugins={toc && !finishEdit ? [[knowledgeToc, { id, toc }]] : undefined}
            source={preview.markdown}
            followLinks
            wikiLinks
            editorSection={MarkdownSection}
            remarkPlugins={[remarkWikiLinks, remarkCallouts]}
            components={components}
            onOpenUrl={onOpenUrl}
          />
        </ImageDocument.Provider>
      </div>
    </MarkdownDocument.Provider>
  );
}

function DataviewBlock({ id, result, onOpenPath }: {
  id: string;
  result: ReturnType<typeof runDataviewQuery>;
  onOpenPath: (path: string) => void;
}) {
  if (result.error) return <p id={id} data-md-start={1} className="my-2 rounded border border-amber-900 bg-amber-950/40 p-2 text-xs text-amber-200">{result.error}</p>;
  if (!result.rows.length) return <p id={id} className="my-2 text-xs text-zinc-500">No Dataview matches.</p>;
  if (result.groups?.length) {
    return (
      <div id={id} className="my-2">
        {result.groups.map(group => (
          <div id={id + "-group-" + group.key} key={group.key}>
            <p id={id + "-group-title-" + group.key} className="mt-2 text-[11px] text-zinc-500">{group.key}</p>
            <DataviewBlock id={id + "-group-rows-" + group.key} result={{ ...result, groups: undefined, rows: group.rows }} onOpenPath={onOpenPath} />
          </div>
        ))}
      </div>
    );
  }
  if (result.query.kind === "LIST") {
    return (
      <ul id={id} className="my-2 list-disc pl-5">
        {result.rows.map((row, index) => (
          <li id={id + "-row-" + index} key={row.note.path + index}>
            <button id={id + "-link-" + index} type="button" className="text-sky-300 hover:underline" onClick={() => onOpenPath(row.note.absolute)}>{row.note.title}</button>
          </li>
        ))}
      </ul>
    );
  }
  const { columns } = result.query;
  return (
    <div id={id} className="my-2 overflow-x-auto">
      <table id={id + "-table"} className="border-collapse">
        <thead id={id + "-head"}>
          <tr id={id + "-head-row"}>
            {columns.map(column => <th id={id + "-head-" + column} key={column} className="border border-zinc-700 bg-zinc-900 px-2 py-1 text-left">{column}</th>)}
          </tr>
        </thead>
        <tbody id={id + "-body"}>
          {result.rows.map((row, index) => (
            <tr id={id + "-row-" + index} key={row.note.path + ":" + index}>
              {columns.map(column => (
                <td id={id + "-cell-" + index + "-" + column} key={column} className="border border-zinc-700 px-2 py-1">
                  {column === "file.link" || column === "file.name" ? (
                    <button id={id + "-cell-link-" + index + "-" + column} type="button" className="text-sky-300 hover:underline" onClick={() => onOpenPath(row.note.absolute)}>
                      {row.values[column] || row.note.title}
                    </button>
                  ) : row.values[column]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
