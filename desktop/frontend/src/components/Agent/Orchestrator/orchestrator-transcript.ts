/** Old worker transcripts stored the instructions and prerequisite output in
 * the user message. Keep the original available, but lead with the objective. */
export function assignmentText(text: string) {
  if (!text.startsWith("Managed assignment: ")) return text;
  const title = text.indexOf("\n");
  const acceptance = text.indexOf("\nAcceptance: ", title);
  const worktree = text.indexOf("\nWorking directory: ", acceptance);
  if (title < 0 || acceptance <= title || worktree < 0 || !text.includes("\nExact files owned: ", worktree)) return text;
  return text.slice(title + 1, acceptance).trim() || text;
}

/** Some harnesses return the coordinator's JSON fallback instead of a chat
 * update. A proposed decision isn't proof of execution or integration. */
export function decisionText(text: string) {
  if (!/^\s*(?:```json\s*)?\{/.test(text)) return;
  try {
    const decision = JSON.parse(text.trim().replace(/^```json\s*/, "").replace(/```$/, ""));
    if (typeof decision.finish !== "boolean" && !Array.isArray(decision.tasks)) return;
    if (decision.finish && typeof decision.summary === "string" && decision.summary.trim()) return decision.summary.trim();
    if (Array.isArray(decision.tasks) && decision.tasks.length) {
      const titles = decision.tasks.map((task: { title?: unknown }) => task?.title);
      if (titles.every((title: unknown) => typeof title === "string" && title.trim())) {
        return `Proposed assignments\n\n${titles.map((title: string) => `- ${title}`).join("\n")}`;
      }
    }
    return "Coordination update";
  } catch {
    return; // Plain replies and incomplete decisions stay readable as written.
  }
}
