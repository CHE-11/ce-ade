export function isMarkdownDocument(path: string, language?: string) {
  return language === "markdown" || /\.(md|markdown|mdx|mdc|mdown|mkd)$/i.test(path);
}

export function markdownTarget(current: string, href: string) {
  const hash = href.indexOf("#");
  try {
    const path = decodeURIComponent((hash < 0 ? href : href.slice(0, hash)).split("?")[0]).replaceAll("\\", "/");
    const heading = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1));
    if (!path) return { path: current, heading };
    if (path.startsWith("//") || /[:\x00-\x1f]/.test(path)) return null;
    const parts = path.startsWith("/") ? [] : current.replaceAll("\\", "/").split("/").slice(0, -1);
    for (const part of path.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!parts.pop()) return null;
      } else {
        if (/^[. ]+$/.test(part)) return null;
        parts.push(part);
      }
    }
    return parts.length ? { path: parts.join("/"), heading } : null;
  } catch {
    return null;
  }
}

function slug(text: string) {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, "").replace(/\s/g, "-");
}

export function findHeading<T extends { textContent: string | null }>(headings: T[], fragment: string) {
  if (!fragment) return;
  const used = new Set<string>();
  const target = slug(fragment);
  return headings.find(node => {
    const base = slug(node.textContent ?? "");
    let name = base;
    for (let i = 1; used.has(name); i++) name = base + "-" + i;
    used.add(name);
    return name === target;
  });
}
