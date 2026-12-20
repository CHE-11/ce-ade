type TagSettings = { autoRenameTag: boolean; autoRenameTagLanguages: string };

export function tagRenameEnabled(settings: TagSettings) {
  return settings.autoRenameTag && /[^,\s]/.test(settings.autoRenameTagLanguages);
}

export function toggleTagRename(settings: TagSettings) {
  return {
    autoRenameTag: !tagRenameEnabled(settings),
    autoRenameTagLanguages: /[^,\s]/.test(settings.autoRenameTagLanguages) ? settings.autoRenameTagLanguages : "*",
  };
}

type Tag = { start: number; name: string };

const voidTags = new Set("area base br col command embed hr img input keygen link menuitem meta param source track wbr".split(" "));

export function tagLanguage(id: string, path: string) {
  if (/\.tsx$/i.test(path)) return "typescriptreact";
  if (/\.jsx$/i.test(path)) return "javascriptreact";
  if (/\.svg$/i.test(path)) return "svg";
  return id;
}

// Skip quoted attributes and JSX expressions, including arrows and comparisons.
function tagEnd(text: string, start: number) {
  let quote = "";
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = "";
      else if (char === "\\" && depth) i++;
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "{") depth++;
    else if (char === "}" && depth) depth--;
    else if (!depth && char === ">") return i;
    else if (!depth && char === "<") break;
  }
  return -1;
}

function* scanTags(text: string, language: string) {
  const html = !["xml", "svg", "vue", "javascriptreact", "typescriptreact"].includes(language);
  const tokens = /<!--|<!\[CDATA\[|<\?|<%|\{\/\*|<(\/?)([\p{L}_$:][\p{L}\p{N}_$.:-]*)(?=[\s/>])/gu;
  const skip: Record<string, string> = { "<!--": "-->", "<![CDATA[": "]]>", "<?": "?>", "<%": "%>", "{/*": "*/}" };
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(text))) {
    const [, closing, name] = match;
    if (!name) {
      const terminator = skip[match[0]];
      const end = text.indexOf(terminator, tokens.lastIndex);
      if (end < 0) return;
      tokens.lastIndex = end + terminator.length;
      continue;
    }
    const tag = { start: tokens.lastIndex - name.length, name };
    const end = tagEnd(text, tokens.lastIndex);
    if (end < 0) continue;
    tokens.lastIndex = end + 1;
    if (!closing && (text[end - 1] === "/" || (html && voidTags.has(name.toLowerCase())))) continue;
    yield { tag, closing, end };
    if (!closing && html && (name === "script" || name === "style")) {
      const close = text.indexOf(`</${name}>`, tokens.lastIndex);
      if (close < 0) return;
      tokens.lastIndex = close;
    }
  }
}

export function closingTag(text: string, cursor: number, language: string) {
  const jsx = language === "javascriptreact" || language === "typescriptreact";
  if (!jsx && !["html", "xml", "svg", "vue", "svelte", "handlebars", "php", "astro"].includes(language)) return;
  const stack: string[] = [];
  const tags = scanTags(text, language);
  for (const { tag, closing, end } of tags) {
    if (end >= cursor) return;
    if (closing) {
      if (stack.pop() !== tag.name) stack.length = 0;
      continue;
    }
    if (end === cursor - 1) {
      // Avoid comparisons, strings and generic type arguments in JSX expressions.
      if (jsx && /[\w$.'"`]/.test(text[tag.start - 2] ?? "")) return;
      const close = `</${tag.name}>`;
      // Reserve existing closers for enclosing tags of the same name.
      let depth = stack.filter(name => name === tag.name).length;
      for (const next of tags) {
        if (next.tag.name !== tag.name) continue;
        depth += next.closing ? -1 : 1;
        if (depth < 0) return;
      }
      return close;
    }
    stack.push(tag.name);
  }
}

/** Offsets are UTF-16 offsets in the unmodified model, including its original line endings. */
export function findTagPair(text: string, cursor: number, language: string): [Tag, Tag] | undefined {
  const stack: Tag[] = [];
  const contains = (tag: Tag) => tag.start <= cursor && cursor <= tag.start + tag.name.length;
  for (const { tag, closing } of scanTags(text, language)) {
    if (closing) {
      const open = stack.pop();
      if (open && (contains(open) || contains(tag))) {
        if (open.name !== tag.name) return;
        return contains(open) ? [open, tag] : [tag, open];
      }
      if (!open || open.name !== tag.name) stack.length = 0;
    } else {
      stack.push(tag);
    }
  }
}

type Change = { rangeOffset: number; rangeLength: number; text: string };

export function pairedEdits(source: string, changes: readonly Change[], language: string) {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const change of changes) {
    const { rangeOffset: offset, rangeLength, text } = change;
    if (!/^[\p{L}\p{N}_$.:-]*$/u.test(text)) continue;
    const pair = findTagPair(source, offset, language);
    if (!pair) continue;
    const [tag, partner] = pair;
    const relative = offset - tag.start;
    if (relative + rangeLength > tag.name.length) continue;
    // Both ends may already be selected. Never overwrite another cursor's edit.
    let start = partner.start;
    let conflict = false;
    for (const other of changes) {
      if (other === change) continue;
      const end = other.rangeOffset + other.rangeLength;
      if (pair.some(t => other.rangeOffset <= t.start + t.name.length && end >= t.start)) {
        conflict = true;
        break;
      }
      if (end <= partner.start) start += other.text.length - other.rangeLength;
    }
    if (conflict) continue;
    if (offset < partner.start) start += text.length - rangeLength;
    start += relative;
    edits.push({ start, end: start + rangeLength, text });
  }
  return edits;
}
