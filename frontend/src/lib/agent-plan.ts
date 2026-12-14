export function planFileName(session: string) {
  return `plan-${session.replace(/[<>:"/\\|?*]/g, "-")}.md`;
}

type PlanItem = { kind: string; turnId: string; text?: string };

function turnMessages(items: readonly PlanItem[], turnId: string) {
  return items
    .filter((item) => item.turnId === turnId && item.kind === "message")
    .map((item) => item.text?.trim())
    .filter(Boolean);
}

export function planDetails(markdown: string) {
  const heading = markdown.match(/^#{1,6}\s+(.+)$/m)?.[1] ?? markdown.trim().split("\n")[0];
  const name = heading?.replace(/[*#]/g, "").replace(/^plan:\s*/i, "").trim().slice(0, 120) || "Implementation plan";
  const steps = [...markdown.matchAll(/^[ \t]*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.+)$/gm)];
  const pending = steps.filter(step => step[1] === " ");
  return { name, total: steps.length, done: steps.length - pending.length, next: pending[0]?.[2] };
}

export function planReply(text: string, streaming = false) {
  if (!streaming && !/<!-- (?:\/plan-update|plan-complete) -->\s*$/.test(text)) return text;
  const start = text.search(/(?:^|\n)<!-- plan-update -->[ \t]*(?:\r?\n|$)/);
  return start < 0 ? text : text.slice(0, start).trimEnd();
}

export function planDirective(directive: string, mode: string, markdown?: string, build = false) {
  if (!markdown?.trim()) return directive;
  const tracking = "Treat this latest plan as the source of truth over earlier drafts. Reconcile it with the current code and the latest user request. Keep every uncompleted step unless explicitly removed. Preserve user edits and prior progress. Use - [x] for completed work, - [ ] for pending work, and - ~~item~~ for dropped work. Record blockers, verification results and the next step for the next turn.";
  const update = mode === "plan" ? "" :
    "Follow the current request and mode. The plan alone does not authorize implementation. When progress or scope changes, append the full revised Markdown plan between standalone lines <!-- plan-update --> and <!-- /plan-update --> after your answer. Leave it out if unchanged." +
    (mode === "ask" ? "" : " Only when the entire plan including verification is complete, end the revised plan with <!-- plan-complete --> instead of <!-- /plan-update -->.");
  const execution = build ? "Implement the remaining checklist in dependency order. Check completed work before repeating it. Continue through verification unless blocked. Always return a plan update with evidence for completed steps and any remaining blockers." : "";
  return [directive, tracking, execution, update, `Current plan:\n${markdown}\n\nEnd of current plan.`].filter(Boolean).join("\n\n");
}

/** Only accept a complete, explicitly delimited update from the final reply. */
export function planProgress(items: readonly PlanItem[], turnId: string, mode: string) {
  const answer = turnMessages(items, turnId).at(-1);
  const match = answer?.match(/(?:^|\n)<!-- plan-update -->[ \t]*\r?\n([\s\S]*?)\r?\n<!-- (\/plan-update|plan-complete) -->$/);
  const markdown = match?.[1].trim();
  if (!markdown || !match) return;
  const pending = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/m.test(markdown);
  const checked = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/m.test(markdown);
  return { markdown, complete: mode !== "ask" && match[2] === "plan-complete" && checked && !pending };
}

/** Ignore progress messages and clarification-only turns. */
export function planMarkdown(items: readonly PlanItem[], turnId: string) {
  const messages = turnMessages(items, turnId);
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
