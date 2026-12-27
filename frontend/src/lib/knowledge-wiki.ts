export type WikiLink = {
  raw: string;
  embed: boolean;
  target: string;
  heading: string;
  alias: string;
  start: number;
  end: number;
};

export type FrontmatterValue = string | number | boolean | string[];
export type Frontmatter = Record<string, FrontmatterValue>;

export type Heading = { level: number; text: string; line: number };
export type NoteTask = { text: string; done: boolean; line: number };
export type NoteBlock = { id: string; line: number };
export type NoteAlias = string;

const NOTE_EXT = /\.(md|markdown|mdx)$/i;
const WIKI = /(!)?\[\[([^\]|#\n]+)(?:#([^\]|\n]+))?(?:\|([^\]\n]+))?\]\]/g;
const TAG = /(^|[^\p{L}\p{N}_/-])#([\p{L}\p{N}_/-]+)/gu;

export function slashPath(path: string) {
  return path.replaceAll("\\", "/");
}

export function isVaultNote(path: string) {
  return NOTE_EXT.test(path);
}

export function noteTitle(path: string) {
  const name = slashPath(path).split("/").pop() ?? path;
  return name.replace(NOTE_EXT, "");
}

export function isHiddenVaultPath(relative: string) {
  const key = slashPath(relative).replace(/^\/+/, "");
  return key === ".ce-ade-vault" || key.startsWith(".ce-ade-vault/")
    || key === ".ce-ade" || key.startsWith(".ce-ade/")
    || key === ".git" || key.startsWith(".git/")
    || key === "node_modules" || key.startsWith("node_modules/")
    || key === ".trash" || key.startsWith(".trash/");
}

export function outsideCode(text: string) {
  const ranges: { start: number; end: number }[] = [];
  let index = 0;
  let fence: string | null = null;
  while (index < text.length) {
    const lineEnd = text.indexOf("\n", index);
    const end = lineEnd < 0 ? text.length : lineEnd + 1;
    const line = text.slice(index, lineEnd < 0 ? text.length : lineEnd).replace(/\r$/, "");
    const fenceMatch = /^(```+|~~~+)/.exec(line);
    if (fence) {
      if (fenceMatch && line.startsWith(fence)) fence = null;
      index = end;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      index = end;
      continue;
    }
    let cursor = index;
    const limit = lineEnd < 0 ? text.length : lineEnd;
    while (cursor < limit) {
      if (text[cursor] === "`") {
        const close = text.indexOf("`", cursor + 1);
        if (close >= 0 && close < limit) {
          if (cursor > index) ranges.push({ start: index, end: cursor });
          cursor = close + 1;
          index = cursor;
          continue;
        }
      }
      cursor += 1;
    }
    if (limit > index) ranges.push({ start: index, end: limit });
    index = end;
  }
  return ranges;
}

function inRanges(ranges: { start: number; end: number }[], at: number) {
  return ranges.some(range => at >= range.start && at < range.end);
}

export function extractWikiLinks(text: string): WikiLink[] {
  const ranges = outsideCode(text);
  const links: WikiLink[] = [];
  WIKI.lastIndex = 0;
  for (const match of text.matchAll(WIKI)) {
    const start = match.index ?? 0;
    if (!inRanges(ranges, start)) continue;
    links.push({
      raw: match[0],
      embed: Boolean(match[1]),
      target: match[2].trim(),
      heading: (match[3] ?? "").trim(),
      alias: (match[4] ?? "").trim(),
      start,
      end: start + match[0].length,
    });
  }
  return links;
}

export function wikiLinkAt(text: string, offset: number) {
  return extractWikiLinks(text).find(link => offset >= link.start && offset <= link.end) ?? null;
}

export function parseFrontmatter(text: string): { data: Frontmatter; body: string; end: number } {
  if (!text.startsWith("---")) return { data: {}, body: text, end: 0 };
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return { data: {}, body: text, end: 0 };
  return { data: parseYamlSubset(match[1]), body: text.slice(match[0].length), end: match[0].length };
}

function yamlValue(raw: string): FrontmatterValue {
  if (raw.startsWith("[") && raw.endsWith("]")) {
    return raw.slice(1, -1).split(",").map(item => unquote(item.trim())).filter(Boolean);
  }
  if (raw === "true" || raw === "false") return raw === "true";
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return unquote(raw);
}

function parseYamlSubset(source: string): Frontmatter {
  const data: Frontmatter = {};
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1];
    const raw = pair[2].trim();
    if (!raw) {
      const items: string[] = [];
      while (index + 1 < lines.length && /^\s+-\s+/.test(lines[index + 1])) {
        index += 1;
        items.push(unquote(lines[index].replace(/^\s+-\s+/, "").trim()));
      }
      if (items.length) {
        data[key] = items;
        continue;
      }
      while (index + 1 < lines.length) {
        const nested = /^(\s+)([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[index + 1]);
        if (!nested) break;
        index += 1;
        const nestedKey = key + "." + nested[2];
        const nestedRaw = nested[3].trim();
        if (!nestedRaw) {
          const nestedItems: string[] = [];
          while (index + 1 < lines.length && /^\s+-\s+/.test(lines[index + 1])) {
            index += 1;
            nestedItems.push(unquote(lines[index].replace(/^\s+-\s+/, "").trim()));
          }
          data[nestedKey] = nestedItems;
        } else data[nestedKey] = yamlValue(nestedRaw);
      }
      continue;
    }
    data[key] = yamlValue(raw);
  }
  return data;
}

function unquote(value: string) {
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

export function extractTags(text: string, frontmatter: Frontmatter = parseFrontmatter(text).data) {
  const tags = new Set<string>();
  const listed = frontmatter.tags ?? frontmatter.tag;
  if (typeof listed === "string") listed.split(/[,\s]+/).filter(Boolean).forEach(tag => tags.add(tag.replace(/^#/, "")));
  if (Array.isArray(listed)) listed.forEach(tag => tags.add(String(tag).replace(/^#/, "")));
  const ranges = outsideCode(text);
  TAG.lastIndex = 0;
  for (const match of text.matchAll(TAG)) {
    const start = (match.index ?? 0) + match[1].length;
    if (!inRanges(ranges, start)) continue;
    tags.add(match[2]);
  }
  return [...tags];
}

export function extractHeadings(text: string): Heading[] {
  const headings: Heading[] = [];
  const ranges = outsideCode(text);
  const lines = text.split(/\n/);
  let offset = 0;
  lines.forEach((line, index) => {
    const clean = line.replace(/\r$/, "");
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(clean);
    if (match && inRanges(ranges, offset)) headings.push({ level: match[1].length, text: match[2], line: index + 1 });
    offset += line.length + 1;
  });
  return headings;
}

export function extractTasks(text: string): NoteTask[] {
  const tasks: NoteTask[] = [];
  const ranges = outsideCode(text);
  const lines = text.split(/\n/);
  let offset = 0;
  lines.forEach((line, index) => {
    const clean = line.replace(/\r$/, "");
    const match = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(clean);
    if (match && inRanges(ranges, offset)) tasks.push({ text: match[2], done: match[1] !== " ", line: index + 1 });
    offset += line.length + 1;
  });
  return tasks;
}

export function noteAliases(frontmatter: Frontmatter): string[] {
  const listed = frontmatter.aliases ?? frontmatter.alias;
  if (typeof listed === "string") return listed.split(/[,\n]/).map(item => item.trim()).filter(Boolean);
  if (Array.isArray(listed)) return listed.map(item => String(item).trim()).filter(Boolean);
  return [];
}

export function extractBlocks(text: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  const ranges = outsideCode(text);
  const lines = text.split(/\n/);
  let offset = 0;
  lines.forEach((line, index) => {
    const clean = line.replace(/\r$/, "");
    const match = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/.exec(clean);
    if (match && inRanges(ranges, offset)) blocks.push({ id: match[1], line: index + 1 });
    offset += line.length + 1;
  });
  return blocks;
}

export function resolveWikiLink(from: string, target: string, notes: readonly string[], aliases: Record<string, string> = {}) {
  const wanted = slashPath(target).replace(/^\.\//, "").trim();
  if (!wanted) return slashPath(from);
  const catalog = notes.map(slashPath);
  const fromDir = slashPath(from).split("/").slice(0, -1).join("/");
  const names = [wanted, NOTE_EXT.test(wanted) ? wanted : wanted + ".md", NOTE_EXT.test(wanted) ? wanted : wanted + ".markdown"];
  const relative = fromDir ? names.map(name => fromDir + "/" + name) : names;
  for (const candidate of [...relative, ...names]) {
    const hit = catalog.find(path => path.toLowerCase() === candidate.toLowerCase());
    if (hit) return hit;
  }
  const aliasHit = aliases[wanted.toLowerCase()] ?? aliases[noteTitle(wanted).toLowerCase()];
  if (aliasHit) return aliasHit;
  const title = noteTitle(wanted).toLowerCase();
  const matches = catalog.filter(path => noteTitle(path).toLowerCase() === title);
  if (!matches.length) return null;
  const sameFolder = matches.find(path => path.split("/").slice(0, -1).join("/") === fromDir);
  return sameFolder ?? matches.slice().sort((left, right) => left.length - right.length || left.localeCompare(right))[0];
}

/** `resolveWikiLink` for many links over the same notes. Each lookup takes the same short time in any vault size. */
export function wikiResolver(notes: readonly string[], aliases: Record<string, string> = {}) {
  const paths = new Map<string, string>();
  const titles = new Map<string, string[]>();
  for (const note of notes) {
    const path = slashPath(note);
    const key = path.toLowerCase();
    if (!paths.has(key)) paths.set(key, path);
    const title = noteTitle(path).toLowerCase();
    const same = titles.get(title);
    if (same) same.push(path);
    else titles.set(title, [path]);
  }
  return (from: string, target: string) => {
    const wanted = slashPath(target).replace(/^\.\//, "").trim();
    if (!wanted) return slashPath(from);
    const fromDir = slashPath(from).split("/").slice(0, -1).join("/");
    const names = NOTE_EXT.test(wanted) ? [wanted] : [wanted, wanted + ".md", wanted + ".markdown"];
    for (const candidate of [...(fromDir ? names.map(name => fromDir + "/" + name) : []), ...names]) {
      const hit = paths.get(candidate.toLowerCase());
      if (hit) return hit;
    }
    const title = noteTitle(wanted).toLowerCase();
    const alias = aliases[wanted.toLowerCase()] ?? aliases[title];
    if (alias) return alias;
    const matches = titles.get(title);
    if (!matches) return null;
    return matches.find(path => path.split("/").slice(0, -1).join("/") === fromDir)
      ?? matches.slice().sort((left, right) => left.length - right.length || left.localeCompare(right))[0];
  };
}

export function aliasIndex(notes: readonly { path: string; aliases?: readonly string[] }[]) {
  const aliases: Record<string, string> = {};
  for (const note of notes) {
    for (const alias of note.aliases ?? []) aliases[alias.toLowerCase()] = note.path;
  }
  return aliases;
}

export function toggleTaskLine(text: string, line: number) {
  const lines = text.split(/\n/);
  const index = line - 1;
  if (index < 0 || index >= lines.length) return text;
  lines[index] = lines[index].replace(/^(\s*[-*+]\s+\[)([ xX])(\])/, (_all, start: string, mark: string, end: string) => start + (mark === " " ? "x" : " ") + end);
  return lines.join("\n");
}

export function linkUnlinkedMention(text: string, title: string) {
  if (!title.trim()) return text;
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp("(^|[^\\p{L}\\p{N}_\\[])(" + escaped + ")(?=$|[^\\p{L}\\p{N}_\\]])", "iu");
  return text.replace(pattern, "$1[[" + title + "]]");
}

export function uniqueStamp(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0"),
  ].join("");
}

export function wikiHref(target: string, heading = "", missing = false) {
  const params = new URLSearchParams({ target, heading, missing: missing ? "1" : "0" });
  return "knowledge-wiki:" + params.toString();
}

export function parseWikiHref(href: string) {
  if (!href.startsWith("knowledge-wiki:")) return null;
  const params = new URLSearchParams(href.slice("knowledge-wiki:".length));
  return {
    target: params.get("target") ?? "",
    heading: params.get("heading") ?? "",
    missing: params.get("missing") === "1",
  };
}

export function rewriteWikiLinks(text: string, resolve: (target: string) => string | null) {
  const links = extractWikiLinks(text).filter(link => !link.embed);
  if (!links.length) return text;
  let next = "";
  let cursor = 0;
  for (const link of links) {
    next += text.slice(cursor, link.start);
    const resolved = resolve(link.target);
    const label = link.alias || link.target + (link.heading ? " > " + link.heading : "");
    next += "[" + label.replaceAll("]", "\\]") + "](" + wikiHref(resolved ?? link.target, link.heading, !resolved) + ")";
    cursor = link.end;
  }
  return next + text.slice(cursor);
}

export type PreviewSegment =
  | { type: "markdown"; text: string }
  | { type: "dataview"; query: string }
  | { type: "embed"; target: string; heading: string };

export function previewSegments(text: string): PreviewSegment[] {
  const { body } = parseFrontmatter(text);
  const segments: PreviewSegment[] = [];
  const fence = /^(```+|~~~+)dataview\s*$/i;
  const lines = body.split(/\n/);
  let markdown: string[] = [];
  const flush = () => {
    if (!markdown.length) return;
    pushMarkdown(markdown.join("\n"), segments);
    markdown = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/\r$/, "");
    const open = fence.exec(line);
    if (!open) {
      markdown.push(lines[index]);
      continue;
    }
    flush();
    const close = open[1];
    const query: string[] = [];
    index += 1;
    while (index < lines.length && !lines[index].replace(/\r$/, "").startsWith(close)) {
      query.push(lines[index]);
      index += 1;
    }
    segments.push({ type: "dataview", query: query.join("\n") });
  }
  flush();
  return segments;
}

function pushMarkdown(text: string, segments: PreviewSegment[]) {
  const links = extractWikiLinks(text).filter(link => link.embed);
  if (!links.length) {
    if (text) segments.push({ type: "markdown", text });
    return;
  }
  let cursor = 0;
  for (const link of links) {
    if (link.start > cursor) segments.push({ type: "markdown", text: text.slice(cursor, link.start) });
    segments.push({ type: "embed", target: link.target, heading: link.heading });
    cursor = link.end;
  }
  if (cursor < text.length) segments.push({ type: "markdown", text: text.slice(cursor) });
}

export type NoteLink =
  | { kind: "external"; href: string }
  | { kind: "heading"; heading: string }
  | { kind: "note"; path: string | null; heading: string; target: string };

export function resolveNoteLink(from: string, href: string, notes: readonly string[], aliases: Record<string, string> = {}): NoteLink | null {
  if (/^https?:\/\//i.test(href)) return { kind: "external", href };
  const wiki = parseWikiHref(href);
  if (wiki) return { kind: "note", path: resolveWikiLink(from, wiki.target, notes, aliases), heading: wiki.heading, target: wiki.target };
  const hash = href.indexOf("#");
  const path = (hash < 0 ? href : href.slice(0, hash)).split("?")[0];
  const heading = hash < 0 ? "" : href.slice(hash + 1);
  if (!path) return heading ? { kind: "heading", heading } : null;
  if (path.startsWith("//") || /[:\x00-\x1f]/.test(path)) return null;
  try {
    const decoded = decodeURIComponent(path).replaceAll("\\", "/");
    const parts = decoded.startsWith("/") ? [] : slashPath(from).split("/").slice(0, -1);
    for (const part of decoded.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!parts.pop()) return null;
      } else parts.push(part);
    }
    const target = parts.join("/");
    return { kind: "note", path: resolveWikiLink(from, target, notes, aliases), heading: heading ? decodeURIComponent(heading) : "", target };
  } catch {
    return null;
  }
}

export function dailyNoteName(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}

export function safeNoteFileName(name: string) {
  const trimmed = name.trim().replace(NOTE_EXT, "");
  const cleaned = trimmed.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "Untitled") + ".md";
}
