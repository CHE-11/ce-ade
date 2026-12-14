export function planFileName(session: string) {
  return `plan-${session.replace(/[<>:"/\\|?*]/g, "-")}.md`;
}

/** Ignore progress messages and clarification-only turns. */
export function planMarkdown(items: readonly { kind: string; turnId: string; text?: string }[], turnId: string) {
  const reply = items
    .filter((item) => item.turnId === turnId && item.kind === "message")
    .map((item) => item.text)
    .join("\n\n");
  const heading = /^#{1,2}\s+(?:implementation )?plan\b/im.exec(reply);
  if (!heading) return;
  const markdown = reply.slice(heading.index).trim();
  return /^\s*```(?:md|markdown)?\s*$/i.test(reply.slice(0, heading.index).split("\n").at(-2) ?? "")
    ? markdown.replace(/\n```$/, "")
    : markdown;
}
