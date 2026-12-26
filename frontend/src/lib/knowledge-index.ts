import {
  aliasIndex,
  extractBlocks,
  extractHeadings,
  extractTags,
  extractTasks,
  extractWikiLinks,
  isHiddenVaultPath,
  isVaultNote,
  noteAliases,
  noteTitle,
  parseFrontmatter,
  resolveWikiLink,
  slashPath,
  type Frontmatter,
  type Heading,
  type NoteBlock,
  type NoteTask,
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
  tasks: NoteTask[];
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
    tasks: extractTasks(text),
  };
}

export function linkNotes(notes: VaultNote[]) {
  const paths = notes.map(note => note.path);
  const aliases = aliasIndex(notes);
  const byPath = new Map(notes.map(note => [note.path, note]));
  for (const note of notes) {
    note.resolved = [...new Set(note.links.map(link => resolveWikiLink(note.path, link.target, paths, aliases)).filter((path): path is string => Boolean(path)))];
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
    if (note.path === path || note.inlinks.includes(path) || current.resolved.includes(note.path)) return false;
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
  const paths = notes.map(note => note.path);
  const aliases = aliasIndex(notes);
  const found: { note: VaultNote; target: string }[] = [];
  for (const note of notes) {
    for (const link of note.links) {
      if (!resolveWikiLink(note.path, link.target, paths, aliases)) found.push({ note, target: link.target });
    }
  }
  return found;
}

export function orphanNotes(notes: readonly VaultNote[]) {
  return notes.filter(note => !note.inlinks.length && !note.resolved.length);
}

export function replaceNote(notes: readonly VaultNote[], next: VaultNote) {
  const copy = notes.filter(note => note.path !== next.path).map(note => ({ ...note, resolved: [...note.resolved], inlinks: [...note.inlinks] }));
  copy.push(next);
  return linkNotes(copy);
}
