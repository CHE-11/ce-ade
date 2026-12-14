export function planFileName(session: string) {
  return `plan-${session.replace(/[<>:"/\\|?*]/g, "-")}.md`;
}

/** Ignore progress messages and clarification-only turns. */
export function planMarkdown(items: readonly { kind: string; turnId: string; text?: string }[], turnId: string) {
  const messages = items
    .filter((item) => item.turnId === turnId && item.kind === "message")
    .map((item) => item.text?.trim())
    .filter(Boolean);
  const reply = messages.join("\n\n");
  const proposed = /<proposed_plan>([\s\S]+?)<\/proposed_plan>/i.exec(reply);
  const body = proposed?.[1].trim() ?? reply;
  const fenced = /^(?:[^#`\r\n]*\r?\n)*```(?:md|markdown)?[ \t]*\r?\n([\s\S]*)\n```$/i.exec(body);
  const markdown = fenced?.[1].trim() ?? body;
  const heading = /^(?:#{1,6}[ \t]+|\*\*|(?=Plan:))(?:(?:proposed|implementation|action|project) )*plan\b/im.exec(markdown);
  if (heading) return markdown.slice(heading.index);

  // Without an explicit plan, only consider the final answer. Earlier messages
  // may contain research notes or a checklist of work already performed.
  const answer = proposed || fenced ? markdown : messages.at(-1);
  if (!answer) return;
  const sections = answer.match(/^(?:#{1,6}[ \t]+|\*\*)?(?:goal|objective|files to (?:change|modify)|implementation(?: steps| checklist)?|steps|risks?|verification|testing|test plan)(?=[:* \t]*$|:)/gim) ?? [];
  const steps = answer.match(/^[ \t]*(?:\d+[.)]|[-*] \[ \])[ \t]+.+/gm) ?? [];
  const checklist = steps.length >= 2 && !answer.includes("?");
  if (!proposed && sections.length < 2 && !checklist) return;
  return /^# /.test(answer) ? answer : `# Plan: Implementation\n\n${answer}`;
}
