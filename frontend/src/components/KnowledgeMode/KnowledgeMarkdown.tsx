import { VaultFiles } from "./VaultFiles";
import { useVaultComponents, VaultComponent } from "./VaultComponent";
import { useContext, useMemo } from "react";
import type { Components } from "react-markdown";
import { PullRequestMarkdown } from "../Panels/PullRequestsPanel/PullRequestMarkdown";
import { MarkdownSection } from "../Editor/MarkdownSection";
import { fieldValue, runDataviewQuery } from "@/lib/knowledge-dataview";
import type { VaultNote } from "@/lib/knowledge-index";
import { remarkCallouts, remarkWikiLinks, replaceInlineQueries } from "@/lib/knowledge-markdown";
import { joinPath, projectKey } from "@/lib/paths";
import { aliasIndex, extractTasks, parseFrontmatter, resolveWikiLink, slashPath } from "@/lib/knowledge-wiki";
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
  hoverPreview?: boolean;
  onOpenUrl: (href: string) => void;
  onOpenPath: (path: string, heading?: string) => void;
  onCreateNote: (name: string) => void;
  onToggleTask?: (line: number) => void;
  onHoverNote?: (note: VaultNote | null, x: number, y: number, open?: boolean) => void;
  onHoverTag?: (tag: string | null, x: number, y: number, open?: boolean) => void;
};

export function KnowledgeMarkdown({ id, path, text, notes, showFrontmatter, showUnresolvedLinks, documentStart = true, draft = text, hoverPreview = true, onOpenUrl, onOpenPath, onCreateNote, onToggleTask, onHoverNote, onHoverTag }: Props) {
  const relative = notes.find(note => projectKey(note.absolute) === projectKey(path))?.path ?? slashPath(path);
  const files = useContext(VaultFiles);
  const catalog = [...notes.map(note => note.path), ...files.paths];
  const aliases = aliasIndex(notes);
  const current = notes.find(note => note.path === relative) ?? null;
  const parsed = parseFrontmatter(text);
  const hideFrontmatter = documentStart && !showFrontmatter && parsed.end > 0;
  const rawSource = hideFrontmatter ? parsed.body : text;
  const source = current ? replaceInlineQueries(rawSource, expr => fieldValue(current, expr, current)) : rawSource;
  const lineOffset = hideFrontmatter ? text.slice(0, parsed.end).split("\n").length - 1 : 0;
  const preview = useVaultComponents(path, source, draft);
  const tasks = extractTasks(text);
  const components = useMemo<Components>(() => ({
    a: ({ node: _node, href, children, ...props }) => {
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
    span: ({ node, children, ...props }) => {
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
    blockquote: ({ node: _node, children, ...props }) => {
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
    input: ({ node: _node, ...props }) => {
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
    div: ({ node, children, ...props }) => {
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
    pre: ({ node: _node, children, ...props }) => {
      const code = Array.isArray(children) ? children[0] : children;
      const className = code && typeof code === "object" && "props" in code ? String((code as { props?: { className?: string } }).props?.className ?? "") : "";
      const query = code && typeof code === "object" && "props" in code ? String((code as { props?: { children?: string } }).props?.children ?? "") : "";
      if (/\blanguage-dataview\b/.test(className)) {
        return <DataviewBlock id={id + "-dataview"} result={runDataviewQuery(query.replace(/\n$/, ""), notes, current)} onOpenPath={onOpenPath} />;
      }
      return <pre {...props} className="my-2 overflow-x-auto rounded-md bg-zinc-950 p-3 font-mono text-xs [&>code]:bg-transparent [&>code]:p-0">{children}</pre>;
    },
  }), [files, preview.tags, aliases, catalog, current, hoverPreview, id, notes, onCreateNote, onHoverNote, onHoverTag, onOpenPath, onOpenUrl, onToggleTask, relative, showUnresolvedLinks, tasks]);

  return (
    <div id={id + "-document"} data-offset={lineOffset || undefined}>
      {documentStart && showFrontmatter && parsed.end > 0 && (
        <pre id={id + "-frontmatter"} data-md-start={1} data-md-end={text.slice(0, parsed.end).split("\n").length} className="mb-3 overflow-x-auto rounded border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-400">{text.slice(0, parsed.end).trimEnd()}</pre>
      )}
      {preview.error && <p id={id + "-component-error"} role="alert" className="my-2 text-sm text-amber-400">MDX preview: {preview.error}</p>}
      <PullRequestMarkdown
        id={id + "-markdown"}
        className="text-[length:inherit] leading-[inherit]"
        source={preview.markdown}
        followLinks
        wikiLinks
        editorSection={MarkdownSection}
        remarkPlugins={[remarkWikiLinks, remarkCallouts]}
        components={components}
        onOpenUrl={onOpenUrl}
      />
    </div>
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
      <ul id={id} className="my-2 list-disc pl-5 text-sm">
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
      <table id={id + "-table"} className="border-collapse text-xs">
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
