export type DocHeading = {
  level: 1 | 2 | 3;
  text: string;
  id: string;
};

export type DocPage = {
  id: string;
  title: string;
  order: number;
  body: string;
  headings: DocHeading[];
};

const rawDocs = import.meta.glob(["./docs/*.mdx", "./docs/*.md"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export const DOC_PAGES: DocPage[] = Object.entries(rawDocs)
  .map(([path, source]) => parseDoc(path, source))
  .filter((page): page is DocPage => page !== null)
  .sort((left, right) => left.order - right.order || left.title.localeCompare(right.title));

function parseDoc(path: string, source: string): DocPage | null {
  const file = path.split(/[/\\]/).pop() ?? path;
  const id = file.replace(/\.mdx?$/i, "");
  const { meta, body } = splitFrontmatter(source);
  if (!body.trim()) return null;
  const headings = readHeadings(body);
  const title = meta.title || headings.find((heading) => heading.level === 1)?.text || id;
  const order = Number.parseInt(meta.order ?? "", 10);
  return {
    id,
    title,
    order: Number.isFinite(order) ? order : 100,
    body,
    headings,
  };
}

function splitFrontmatter(source: string) {
  const text = source.replace(/^\uFEFF/, "");
  if (!text.startsWith("---")) return { meta: {} as Record<string, string>, body: text };
  const end = text.indexOf("\n---", 3);
  if (end < 0) return { meta: {} as Record<string, string>, body: text };
  const meta: Record<string, string> = {};
  for (const line of text.slice(3, end).split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    meta[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, body: text.slice(end + 4).replace(/^\r?\n/, "") };
}

function readHeadings(body: string): DocHeading[] {
  const used = new Set<string>();
  const headings: DocHeading[] = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!match) continue;
    const level = match[1].length as 1 | 2 | 3;
    const text = match[2]
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[`*_]/g, "")
      .trim();
    if (!text) continue;
    let id = slugify(text);
    let suffix = 2;
    while (used.has(id)) {
      id = `${slugify(text)}-${suffix}`;
      suffix += 1;
    }
    used.add(id);
    headings.push({ level, text, id });
  }
  return headings;
}

function slugify(text: string) {
  const slug = text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}
