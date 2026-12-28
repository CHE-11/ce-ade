import { VaultFiles } from "./VaultFiles";
import { useContext, useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import { findHeading } from "@/lib/markdown-links";
import { OpenKnowledgeLink } from "./KnowledgeLinkDialog";
import type { VaultNote } from "@/lib/knowledge-index";
import type { VaultSettings } from "@/lib/knowledge-vault";
import { joinPath, projectKey } from "@/lib/paths";
import { aliasIndex, resolveNoteLink, slashPath, toggleTaskLine } from "@/lib/knowledge-wiki";
import { KnowledgeLivePreview } from "./KnowledgeLivePreview";
import { KnowledgeMarkdown } from "./KnowledgeMarkdown";
import { MarkdownFolds } from "../Editor/MarkdownSection";
import { useState } from "react";

type Props = {
  id: string;
  paneId: string;
  path: string;
  text: string;
  notes: VaultNote[];
  readable: boolean;
  fontSize?: number;
  live?: boolean;
  heading?: string;
  settings: Pick<VaultSettings, "showFrontmatter" | "showUnresolvedLinks" | "foldHeadings" | "createMissingNotes" | "hoverPreview" | "showProperties">;
  onChange?: (text: string) => void;
  onOpenPath: (path: string, heading?: string) => void;
  onCreateNote: (name: string) => void;
  onError?: (message: string) => void;
  onHoverNote?: (note: VaultNote | null, x: number, y: number, open?: boolean) => void;
  onHoverTag?: (tag: string | null, x: number, y: number, open?: boolean) => void;
  onInsertTemplate?: () => void;
};

export function KnowledgePreview({ id, paneId, path, text, notes, readable, fontSize, live, heading, settings, onChange, onOpenPath, onCreateNote, onError, onHoverNote, onHoverTag, onInsertTemplate }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set());
  const relative = notes.find(note => projectKey(note.absolute) === projectKey(path))?.path ?? slashPath(path);
  const files = useContext(VaultFiles);
  const openExternalLink = useContext(OpenKnowledgeLink);
  const catalog = [...notes.map(note => note.path), ...files.paths];
  const aliases = aliasIndex(notes);

  function createNote(name: string) {
    if (!settings.createMissingNotes) {
      onError?.("Note not found: " + name);
      return;
    }
    onCreateNote(name);
  }

  function openHref(href: string) {
    const link = resolveNoteLink(relative, href, catalog, aliases);
    if (!link) {
      onError?.("Invalid or unsupported note link: " + href);
      return;
    }
    if (link.kind === "external") {
      void openExternalLink(link.href).catch(error => onError?.(String(error)));
      return;
    }
    if (link.kind === "heading") {
      const headings = Array.from(root.current?.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6") ?? []);
      findHeading(headings, link.heading)?.scrollIntoView({ block: "start" });
      return;
    }
    if (link.path) {
      const note = notes.find(item => item.path === link.path);
      if (note) onOpenPath(note.absolute, link.heading);
      else if (files.root && files.paths.includes(link.path)) onOpenPath(joinPath(files.root, link.path));
      return;
    }
    if (!settings.createMissingNotes) {
      onError?.("Note not found: " + link.target);
      return;
    }
    createNote(link.target);
  }

  function toggleTask(line: number) {
    onChange?.(toggleTaskLine(text, line));
  }

  useEffect(() => {
    if (!heading || !root.current) return;
    const headings = Array.from(root.current.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"));
    findHeading(headings, heading)?.scrollIntoView({ block: "start" });
    if (heading.startsWith("^")) {
      const block = Array.from(root.current.querySelectorAll<HTMLElement>("[data-md-start]")).find(node => node.textContent?.includes(heading));
      block?.scrollIntoView({ block: "start" });
    }
  }, [heading, text]);

  // The default 14 maps to text-sm (0.875rem), so note text follows app zoom.
  const noteStyle = fontSize ? { fontSize: `${fontSize / 16}rem` } : undefined;
  if (live && onChange) {
    return (
      <div id={id} ref={root} className="flex min-h-0 flex-1 flex-col text-sm" style={noteStyle}>
        <KnowledgeLivePreview
          id={id + "-live"}
          paneId={paneId}
          path={path}
          text={text}
          notes={notes}
          readable={readable}
          heading={heading}
          showFrontmatter={settings.showFrontmatter}
          showUnresolvedLinks={settings.showUnresolvedLinks}
          foldHeadings={settings.foldHeadings}
          hoverPreview={settings.hoverPreview}
          onChange={onChange}
          onOpenUrl={openHref}
          onOpenPath={onOpenPath}
          onCreateNote={createNote}
          onHoverNote={onHoverNote}
          onHoverTag={onHoverTag}
          onInsertTemplate={onInsertTemplate}
        />
      </div>
    );
  }

  return (
    <div id={id} ref={root} className={cn("min-h-0 flex-1 overflow-auto px-6 py-4 text-sm", readable && "mx-auto w-full max-w-3xl")} style={noteStyle}>
      <MarkdownFolds.Provider value={settings.foldHeadings ? { id, folded, toggle: line => setFolded(current => {
        const next = new Set(current);
        if (!next.delete(line)) next.add(line);
        return next;
      }), offset: 0, continues: false } : null}>
        <KnowledgeMarkdown
          id={id + "-read"}
          path={path}
          text={text}
          notes={notes}
          showFrontmatter={settings.showFrontmatter}
          showUnresolvedLinks={settings.showUnresolvedLinks}
          hoverPreview={settings.hoverPreview}
          onOpenUrl={openHref}
          onOpenPath={onOpenPath}
          onCreateNote={createNote}
          onToggleTask={onChange ? toggleTask : undefined}
          onHoverNote={onHoverNote}
          onHoverTag={onHoverTag}
        />
      </MarkdownFolds.Provider>
      {!text.trim() && <p id={id + "-empty"} className="text-sm text-zinc-500">This note is empty.</p>}
    </div>
  );
}
