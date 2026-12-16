import type { EditorSettings } from "../../../types/git";

type WrapSettings = Pick<EditorSettings, "wordWrap" | "wrapGlobs" | "noWrapGlobs">;

function patterns(value: string) {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function fileRule(path: string) {
  const name = path.split(/[\\/]/).pop()!.toLowerCase();
  const dot = name.lastIndexOf(".");
  const rule = dot > 0 && dot < name.length - 1 ? "*" + name.slice(dot) : name;
  return { name, rule };
}

// Match filename wildcards without interpreting user input as a regular expression.
function matches(pattern: string, name: string) {
  let i = 0, j = 0, star = -1, retry = 0;
  while (j < name.length) {
    if (pattern[i] === "*") {
      star = i++;
      retry = j;
    } else if (pattern[i] === "?" || pattern[i] === name[j]) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++retry;
    } else return false;
  }
  return /^\**$/.test(pattern.slice(i));
}

export function wrapsFile(settings: WrapSettings, path: string) {
  const { name, rule } = fileRule(path);
  const wrap = patterns(settings.wrapGlobs.toLowerCase());
  const noWrap = patterns(settings.noWrapGlobs.toLowerCase());
  // A command-generated rule must override even a matching wildcard in the opposite list.
  if (noWrap.includes(rule)) return false;
  if (wrap.includes(rule)) return true;
  if (noWrap.some(pattern => matches(pattern, name))) return false;
  return wrap.some(pattern => matches(pattern, name)) || settings.wordWrap;
}

export function toggleFileWrap(settings: WrapSettings, path: string) {
  const { rule } = fileRule(path);
  const wrap = !wrapsFile(settings, path);
  function update(value: string, add: boolean) {
    const lines = patterns(value).filter(line => line.toLowerCase() !== rule);
    if (add) lines.push(rule);
    return lines.join("\n");
  }
  return {
    wrapGlobs: update(settings.wrapGlobs, wrap),
    noWrapGlobs: update(settings.noWrapGlobs, !wrap),
  };
}
