import type { DocHeading, DocPage } from "./catalog";

export type DocSearchMatch = {
  key: string;
  docId: string;
  docTitle: string;
  headingId: string | null;
  label: string;
  snippet: string;
  rank: number;
};

type DocSection = {
  headingId: string | null;
  headingText: string;
  text: string;
};

function searchTokens(query: string) {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export type OutlineGroup = {
  heading: DocHeading;
  children: DocHeading[];
};

export function filterOutline(pages: readonly DocPage[], query: string) {
  const tokens = searchTokens(query);
  const matches = (label: string) => tokens.every(token => label.toLowerCase().includes(token));

  return pages.flatMap(page => {
    const groups: OutlineGroup[] = [];
    for (const heading of page.headings) {
      if (heading.level < 2) continue;
      if (heading.level === 2 || groups.length === 0) groups.push({ heading, children: [] });
      else if (matches(heading.text)) groups[groups.length - 1].children.push(heading);
    }
    const visible = groups.filter(group => group.children.length || matches(group.heading.text));
    return visible.length || matches(page.title) ? [{ page, groups: visible }] : [];
  });
}

export function searchDocs(pages: readonly DocPage[], query: string): DocSearchMatch[] {
  const tokens = searchTokens(query);
  if (tokens.length === 0) return [];
  const matches: DocSearchMatch[] = [];

  for (const page of pages) {
    for (const section of sectionsOf(page)) {
      const body = plainText(section.text);
      const haystack = `${page.title} ${section.headingText} ${body}`.toLowerCase();
      if (!tokens.every((token) => haystack.includes(token))) continue;
      const label = section.headingId ? section.headingText : page.title;
      matches.push({
        key: `${page.id}:${section.headingId ?? "title"}`,
        docId: page.id,
        docTitle: page.title,
        headingId: section.headingId,
        label,
        snippet: snippetOf(body || section.headingText, tokens),
        rank: rankOf(label, page.title, tokens),
      });
    }
  }

  return matches.sort((left, right) => left.rank - right.rank || left.docTitle.localeCompare(right.docTitle) || left.label.localeCompare(right.label));
}

function sectionsOf(page: DocPage): DocSection[] {
  const sections: DocSection[] = [{ headingId: null, headingText: page.title, text: "" }];
  let fenced = false;
  let headingIndex = 0;
  for (const line of page.body.split(/\r?\n/)) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      fenced = !fenced;
      sections[sections.length - 1].text += ` ${line}`;
      continue;
    }
    const match = !fenced ? /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (match) {
      const heading = page.headings[headingIndex];
      headingIndex += 1;
      if (heading?.level === 1) {
        sections[0].headingText = heading.text;
        continue;
      }
      if (heading) {
        sections.push({ headingId: heading.id, headingText: heading.text, text: "" });
        continue;
      }
    }
    sections[sections.length - 1].text += ` ${line}`;
  }
  return sections;
}

function plainText(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, " ").replace(/```/g, " "))
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~]/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function snippetOf(text: string, tokens: readonly string[]) {
  const source = text.replace(/\s+/g, " ").trim();
  if (!source) return "";
  const lower = source.toLowerCase();
  let at = -1;
  for (const token of tokens) {
    const found = lower.indexOf(token);
    if (found >= 0 && (at < 0 || found < at)) at = found;
  }
  const start = Math.max(0, (at < 0 ? 0 : at) - 36);
  const end = Math.min(source.length, start + 140);
  const slice = source.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${slice}${end < source.length ? "…" : ""}`;
}

function rankOf(label: string, title: string, tokens: readonly string[]) {
  const heading = label.toLowerCase();
  const page = title.toLowerCase();
  if (tokens.every((token) => heading.includes(token))) return 0;
  if (tokens.every((token) => page.includes(token))) return 1;
  return 2;
}
