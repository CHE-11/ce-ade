import { extractHeadings, noteTitle, parseFrontmatter, slashPath } from "./knowledge-wiki";
import { writeFrontmatter } from "./knowledge-properties";

export function rewriteWikiTargets(text: string, rename: (target: string) => string | null) {
  return text.replace(/(!)?\[\[([^\]|#\n]+)(#[^\]|\n]+)?(\|[^\]\n]+)?\]\]/g, (raw, embed: string | undefined, target: string, heading = "", alias = "") => {
    const next = rename(target.trim());
    if (!next) return raw;
    return (embed ?? "") + "[[" + next + heading + alias + "]]";
  });
}

export function rewriteTag(text: string, from: string, to: string) {
  const source = from.replace(/^#/, "");
  const dest = to.replace(/^#/, "");
  const parsed = parseFrontmatter(text);
  const tags = parsed.data.tags ?? parsed.data.tag;
  let next = text;
  if (typeof tags === "string" || Array.isArray(tags)) {
    const list = (Array.isArray(tags) ? tags : tags.split(/[,\s]+/)).map(tag => String(tag).replace(/^#/, "") === source ? dest : String(tag).replace(/^#/, ""));
    next = writeFrontmatter(text, { ...parsed.data, tags: list });
  }
  const pattern = new RegExp("(^|[^\\p{L}\\p{N}_/-])#" + source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?=$|[^\\p{L}\\p{N}_/-])", "gu");
  return next.replace(pattern, "$1#" + dest);
}

export function extractSelection(text: string, start: number, end: number, title: string) {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(start, end);
  const selected = text.slice(from, to).trim();
  const body = selected || title;
  const link = "[[" + title + "]]";
  return {
    note: "# " + title + "\n\n" + body + "\n",
    source: text.slice(0, from) + link + text.slice(to),
  };
}

export function mergeNotes(primary: string, secondary: string, secondaryTitle: string) {
  const left = primary.replace(/\s*$/, "");
  const right = parseFrontmatter(secondary).body.trim();
  return left + "\n\n## " + secondaryTitle + "\n\n" + right + "\n";
}

export function splitNoteByHeadings(text: string, minLevel = 2) {
  const headings = extractHeadings(text).filter(heading => heading.level <= minLevel);
  if (headings.length < 2) return [];
  const lines = text.split(/\n/);
  return headings.map((heading, index) => {
    const start = heading.line - 1;
    const end = index + 1 < headings.length ? headings[index + 1].line - 1 : lines.length;
    return {
      title: heading.text,
      text: lines.slice(start, end).join("\n").replace(/\s*$/, "") + "\n",
    };
  });
}

export function formatMarkdownTable(text: string, line: number) {
  const lines = text.split(/\n/);
  const index = Math.max(0, Math.min(lines.length - 1, line - 1));
  if (!/\|/.test(lines[index] ?? "")) return text;
  let start = index;
  let end = index;
  while (start > 0 && /\|/.test(lines[start - 1])) start -= 1;
  while (end + 1 < lines.length && /\|/.test(lines[end + 1])) end += 1;
  const rows = lines.slice(start, end + 1).map(row => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim()));
  const width = Math.max(...rows.map(row => row.length), 1);
  const padded = rows.map(row => Array.from({ length: width }, (_, column) => row[column] ?? ""));
  const sizes = Array.from({ length: width }, (_, column) => Math.max(3, ...padded.map(row => row[column].length)));
  const formatted = padded.map((row, rowIndex) => {
    const cells = row.map((cell, column) => {
      if (rowIndex === 1 && /^:?-+:?$/.test(cell.replace(/\s/g, ""))) {
        const left = cell.startsWith(":");
        const right = cell.endsWith(":");
        return (left ? ":" : "") + "-".repeat(Math.max(3, sizes[column] - (left ? 1 : 0) - (right ? 1 : 0))) + (right ? ":" : "");
      }
      return cell.padEnd(sizes[column], " ");
    });
    return "| " + cells.join(" | ") + " |";
  });
  return [...lines.slice(0, start), ...formatted, ...lines.slice(end + 1)].join("\n");
}

export function noteRenameTargets(fromPath: string, toPath: string) {
  const from = slashPath(fromPath);
  const to = slashPath(toPath);
  const names = new Set([from, noteTitle(from), from.replace(/\.(md|markdown|mdx)$/i, "")]);
  return (target: string) => {
    const key = slashPath(target).replace(/^\.\//, "");
    if (names.has(key) || names.has(noteTitle(key)) || key.toLowerCase() === noteTitle(from).toLowerCase()) {
      return to.replace(/\.(md|markdown|mdx)$/i, "");
    }
    return null;
  };
}
