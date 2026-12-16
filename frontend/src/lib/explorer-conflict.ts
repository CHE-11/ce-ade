export type ConflictChoice = "replace" | "copy" | "skip";

export async function explorerDestination(
  name: string,
  stat: (name: string) => Promise<{ exists: boolean; folder: boolean }>,
  ask: (folder: boolean) => Promise<ConflictChoice>,
) {
  const existing = await stat(name);
  if (!existing.exists) return { name, replace: false };
  const choice = await ask(existing.folder);
  if (choice === "skip") return null;
  if (choice === "replace") return { name, replace: true };

  const dot = name.lastIndexOf(".");
  const split = dot > 0 && !existing.folder ? dot : name.length;
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? " - Copy" : ` - Copy (${i})`;
    const candidate = name.slice(0, split) + suffix + name.slice(split);
    if (!(await stat(candidate)).exists) return { name: candidate, replace: false };
  }
}
