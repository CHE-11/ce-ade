/** Both inputs are forward-slash paths relative to the same project root. */
export function relativeImport(from: string, target: string) {
  const parent = from.split("/").slice(0, -1);
  const parts = target.split("/");
  let common = 0;
  while (common < parent.length && common < parts.length - 1 && parent[common] === parts[common]) common++;
  const prefix = "../".repeat(parent.length - common) || "./";
  return prefix + parts.slice(common).join("/");
}
