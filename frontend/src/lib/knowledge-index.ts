import {
  aliasIndex,
  extractBlocks,
  extractHeadings,
  extractTags,
  extractWikiLinks,
  isHiddenVaultPath,
  isVaultNote,
  noteAliases,
  noteTitle,
  parseFrontmatter,
  wikiResolver,
  slashPath,
  type Frontmatter,
  type Heading,
  type NoteBlock,
  type WikiLink,
} from "./knowledge-wiki";
import { searchVault, type SearchHit } from "./knowledge-search";

export type VaultNote = {
  path: string;
  absolute: string;
  title: string;
  text: string;
  mtimeMs: number;
  frontmatter: Frontmatter;
  tags: string[];
  aliases: string[];
  links: WikiLink[];
  resolved: string[];
  inlinks: string[];
  headings: Heading[];
  blocks: NoteBlock[];
};

export function buildNote(path: string, absolute: string, text: string, mtimeMs: number): VaultNote {
  const relative = slashPath(path);
  const parsed = parseFrontmatter(text);
  return {
    path: relative,
    absolute,
    title: typeof parsed.data.title === "string" && parsed.data.title.trim() ? parsed.data.title.trim() : noteTitle(relative),
    text,
    mtimeMs,
    frontmatter: parsed.data,
    tags: extractTags(text, parsed.data),
    aliases: noteAliases(parsed.data),
    links: extractWikiLinks(text),
    resolved: [],
    inlinks: [],
    headings: extractHeadings(text),
    blocks: extractBlocks(text),
  };
}

export function linkNotes(notes: VaultNote[]) {
  const resolve = wikiResolver(notes.map(note => note.path), aliasIndex(notes));
  const byPath = new Map(notes.map(note => [note.path, note]));
  for (const note of notes) {
    note.resolved = [...new Set(note.links.map(link => resolve(note.path, link.target)).filter((path): path is string => Boolean(path)))];
    note.inlinks = [];
  }
  for (const note of notes) {
    for (const target of note.resolved) {
      const dest = byPath.get(target);
      if (dest && dest.path !== note.path && !dest.inlinks.includes(note.path)) dest.inlinks.push(note.path);
    }
  }
  return notes;
}

export function noteCatalog(paths: readonly string[]) {
  return paths.map(slashPath).filter(path => isVaultNote(path) && !isHiddenVaultPath(path));
}

/** Notes already have switcher entries with titles and aliases. */
export function otherVaultFiles(paths: readonly string[], trashFolder: string) {
  const trash = slashPath(trashFolder).replace(/^\/+|\/+$/g, "");
  return paths.map(slashPath).filter(path =>
    !isVaultNote(path) && !isHiddenVaultPath(path) && !(trash && path.startsWith(trash + "/"))
  );
}

export function backlinks(notes: readonly VaultNote[], path: string) {
  const current = notes.find(note => note.path === path);
  if (!current) return [];
  return current.inlinks.map(link => notes.find(note => note.path === link)).filter((note): note is VaultNote => Boolean(note));
}

export function outgoing(notes: readonly VaultNote[], path: string) {
  const current = notes.find(note => note.path === path);
  if (!current) return [];
  return current.resolved.map(link => notes.find(note => note.path === link)).filter((note): note is VaultNote => Boolean(note));
}

export function unlinkedMentions(notes: readonly VaultNote[], path: string) {
  const current = notes.find(note => note.path === path);
  if (!current) return [];
  const names = [current.title, ...current.aliases].filter(Boolean);
  if (!names.length) return [];
  const pattern = new RegExp("(^|[^\\p{L}\\p{N}_])(" + names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")([^\\p{L}\\p{N}_]|$)", "iu");
  return notes.filter(note => {
    if (note.path === path || current.inlinks.includes(note.path)) return false;
    return pattern.test(note.text);
  });
}

export function tagIndex(notes: readonly VaultNote[]) {
  const tags = new Map<string, string[]>();
  for (const note of notes) {
    for (const tag of note.tags) {
      const list = tags.get(tag) ?? [];
      list.push(note.path);
      tags.set(tag, list);
    }
  }
  return [...tags.entries()].sort((left, right) => left[0].localeCompare(right[0]) || right[1].length - left[1].length);
}

export function searchNoteHits(notes: readonly VaultNote[], query: string): SearchHit[] {
  return searchVault(notes, query);
}

export function graphEdges(notes: readonly VaultNote[]) {
  const edges: { from: string; to: string }[] = [];
  for (const note of notes) {
    for (const target of note.resolved) {
      if (target !== note.path) edges.push({ from: note.path, to: target });
    }
  }
  return edges;
}

export function brokenLinks(notes: readonly VaultNote[]) {
  const resolve = wikiResolver(notes.map(note => note.path), aliasIndex(notes));
  const found: { note: VaultNote; target: string }[] = [];
  for (const note of notes) {
    for (const link of note.links) {
      if (!resolve(note.path, link.target)) found.push({ note, target: link.target });
    }
  }
  return found;
}

export function orphanNotes(notes: readonly VaultNote[]) {
  return notes.filter(note => !note.inlinks.length && !note.resolved.length);
}

/** The same notes with some added, replaced or removed. The given notes are not changed. */
export function replaceNotes(notes: readonly VaultNote[], next: readonly VaultNote[], removed: (path: string) => boolean = () => false) {
  const incoming = new Map(next.map(note => [note.path, note]));
  const kept = notes.filter(note => incoming.has(note.path) || !removed(note.path)).map(note => {
    const found = incoming.get(note.path);
    incoming.delete(note.path);
    return { ...(found ?? note) };
  });
  return linkNotes([...kept, ...[...incoming.values()].map(note => ({ ...note }))]);
}
