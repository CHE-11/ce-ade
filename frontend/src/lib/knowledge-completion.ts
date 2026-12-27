import { noteTitle } from "./knowledge-wiki";
import type { VaultNote } from "./knowledge-index";

export type WikiMatch = { label: string; path: string; target: string; search: string };
export type WikiQuery = { start: number; end: number; query: string; headingOf?: string; suffix: string };

/** Offsets exclude the opening brackets. Reuse existing closers, anchors and aliases. */
export function wikiQuery(text: string, caret: number): WikiQuery | null {
  const line = text.slice(text.lastIndexOf("\n", caret - 1) + 1, caret);
  const match = /(?<!\\)\[\[([^\[\]|#\n]*)(?:#([^\[\]|\n]*))?$/.exec(line);
  if (!match || (line.slice(0, match.index).match(/`+/g)?.length ?? 0) % 2) return null;
  const query = match[2] ?? match[1];
  const rest = text.slice(caret);
  const tail = /^[^\[\]\n|#]*(?=[|#][^\[\]\n]*\]\]|\]\])/.exec(rest)?.[0] ?? "";
  const beyond = rest.slice(tail.length);
  const close = /^\]{1,2}/.exec(beyond)?.[0] ?? "";
  return {
    start: caret - query.length,
    end: caret + tail.length + close.length,
    query,
    headingOf: match[2] == null ? undefined : match[1],
    suffix: /^[#|]/.test(beyond) ? "" : "]]",
  };
}

export function wikiFiles(notes: readonly VaultNote[], files: readonly string[]): WikiMatch[] {
  const counts = new Map<string, number>();
  for (const note of notes) {
    const key = noteTitle(note.path).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const result = notes.map(note => {
    const name = noteTitle(note.path);
    const target = counts.get(name.toLowerCase()) === 1 ? name : note.path;
    return { label: note.title, path: note.path, target, search: [note.title, note.path, ...note.aliases].join(" ").toLowerCase() };
  });
  for (const path of files) {
    result.push({ label: path.split("/").pop()!, path, target: path, search: path.toLowerCase() });
  }
  return result;
}

export function wikiMatches(items: readonly WikiMatch[], query: string, limit = 30) {
  const words = query.toLowerCase().trim().split(/\s+/);
  if (!words[0]) return items.slice(0, limit);
  return items.filter(item => words.every(word => item.search.includes(word)))
    .sort((a, b) => Number(b.label.toLowerCase().startsWith(words[0])) - Number(a.label.toLowerCase().startsWith(words[0]))
      || a.label.localeCompare(b.label))
    .slice(0, limit);
}
