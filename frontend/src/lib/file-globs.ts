export function patterns(value: string) {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

// Match filename wildcards without interpreting user input as a regular expression.
export function matches(pattern: string, name: string) {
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

// A matching directory hides its whole subtree, including paths from the flat index.
function matchesPath(pattern: string[], parts: string[]) {
  let i = 0, j = 0, star = -1, retry = 0;
  while (i < pattern.length) {
    if (pattern[i] === "**") {
      star = i++;
      retry = j;
    } else if (j === parts.length) {
      return false;
    } else if (matches(pattern[i], parts[j])) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++retry;
    } else return false;
  }
  return true;
}

/** Bare names match at any depth. Paths with a slash start at the project root. */
export function hiddenFileMatcher(globs: string) {
  const rules = patterns(globs.toLowerCase()).map(line => {
    const path = line.replaceAll("\\", "/").replace(/\/+$/, "");
    return path.includes("/") ? path.split("/").filter(Boolean) : ["**", path];
  }).filter(rule => rule.length && rule.at(-1));
  if (!rules.length) return undefined;
  return (relativePath: string) => {
    const parts = relativePath.toLowerCase().split(/[\\/]/);
    return rules.some(rule => matchesPath(rule, parts));
  };
}
