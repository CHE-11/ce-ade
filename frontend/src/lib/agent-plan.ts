export function planFileName(session: string) {
  return `plan-${session.replace(/[<>:"/\\|?*]/g, "-")}.md`;
}

export type PlanEntry = { content: string; status?: string };
export type PlanItem = { kind: string; turnId: string; text?: string; entries?: readonly PlanEntry[] };

function turnMessages(items: readonly PlanItem[], turnId: string) {
  return items
    .filter((item) => item.turnId === turnId && item.kind === "message")
    .map((item) => item.text?.trim())
    .filter((text): text is string => Boolean(text));
}

export function checklist(markdown: string) {
  const steps: { offset: number; done: boolean; label: string; section: string; group: number }[] = [];
  let section = "", group = 0, fence = "";
  for (const line of markdown.matchAll(/^[^\r\n]+/gm)) {
    const value = line[0];
    const marker = value.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    const heading = value.match(/^\s*#{1,6}\s+(.+)/);
    if (heading) { section = heading[1]; group++; continue; }
    const item = value.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]\s+(.+)$/);
    if (item) steps.push({ offset: line.index! + item[1].length, done: item[2] !== " ", label: item[3], section, group });
  }
  return steps;
}

export function toggleStep(markdown: string, offset: number) {
  const step = checklist(markdown).find(item => item.offset === offset);
  return step ? markdown.slice(0, offset) + (step.done ? " " : "x") + markdown.slice(offset + 1) : markdown;
}

export function planDetails(markdown: string) {
  const heading = markdown.match(/^#{1,6}\s+(.+)$/m)?.[1] ?? markdown.trim().split("\n")[0];
  const name = heading?.replace(/[*#]/g, "").replace(/^plan:\s*/i, "").trim().slice(0, 120) || "Implementation plan";
  const steps = checklist(markdown);
  const pending = steps.filter(step => !step.done);
  return { name, total: steps.length, done: steps.length - pending.length, next: pending[0]?.label };
}

const COMPLETE_PLAN_UPDATE_RE = /(?:^|\r?\n)<!-- plan-update -->[ \t]*\r?\n([\s\S]*?)\r?\n<!-- (\/plan-update|plan-complete) -->[ \t]*(?=\r?\n|$)/g;

export function planReply(text: string, streaming = false) {
  let cleaned = text.replace(COMPLETE_PLAN_UPDATE_RE, "");
  if (streaming) {
    const start = cleaned.search(/(?:^|\r?\n)<!-- plan-update -->[ \t]*(?:\r?\n|$)/);
    if (start >= 0) cleaned = cleaned.slice(0, start);
  }
  return cleaned.replace(/\n{3,}/g, "\n\n").trimEnd();
}

export function planDirective(directive: string, mode: string, markdown?: string, build = false) {
  if (!markdown?.trim()) return directive;
  const tracking = "Treat this latest plan as the source of truth over earlier drafts. Reconcile it with the current code and the latest user request. Keep every uncompleted step unless explicitly removed. Preserve user edits and prior progress. Use - [x] for completed work, - [ ] for pending work, and - ~~item~~ for dropped work. Record blockers, verification results and the next step for the next turn.";
  const update = mode === "plan"
    ? "When revising the plan across multiple steps, you may emit intermediate updates between standalone lines <!-- plan-update --> and <!-- /plan-update --> as findings change, and finish with the complete revised Markdown plan."
    : "Follow the current request and mode. The plan alone does not authorize implementation. Continuously keep the plan up to date during the run: whenever a checklist step completes, scope changes, or new blockers/verification results are found, immediately emit the full revised Markdown plan between standalone lines <!-- plan-update --> and <!-- /plan-update --> rather than waiting until the end of the turn, and emit a final update after your answer if anything changed." +
      (mode === "ask" ? "" : " Only when the entire plan including verification is complete, end the final revised plan with <!-- plan-complete --> instead of <!-- /plan-update -->.");
  const execution = build ? "Implement the remaining checklist in dependency order. Check completed work before repeating it. Continue through verification unless blocked. Always return a plan update with evidence for completed steps and any remaining blockers." : "";
  return [directive, tracking, execution, update, `Current plan:\n${markdown}\n\nEnd of current plan.`].filter(Boolean).join("\n\n");
}

/** Accept complete, explicitly delimited updates from any message in the turn, using the latest one. */
export function planProgress(items: readonly PlanItem[], turnId: string, mode: string) {
  let latest: { markdown: string; complete: boolean; messageIndex: number } | undefined;
  items.forEach((item, index) => {
    if (item.turnId !== turnId || item.kind !== "message" || !item.text) return;
    COMPLETE_PLAN_UPDATE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = COMPLETE_PLAN_UPDATE_RE.exec(item.text)) !== null) {
      const markdown = match[1].trim();
      if (!markdown) continue;
      const pending = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/m.test(markdown);
      const checked = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/m.test(markdown);
      latest = {
        markdown,
        complete: mode !== "ask" && match[2] === "plan-complete" && checked && !pending,
        messageIndex: index,
      };
    }
  });
  if (!latest) return undefined;
  return { markdown: latest.markdown, complete: latest.complete };
}

function planProgressWithIndex(items: readonly PlanItem[], turnId: string, mode: string) {
  let latest: { markdown: string; complete: boolean; messageIndex: number } | undefined;
  items.forEach((item, index) => {
    if (item.turnId !== turnId || item.kind !== "message" || !item.text) return;
    COMPLETE_PLAN_UPDATE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = COMPLETE_PLAN_UPDATE_RE.exec(item.text)) !== null) {
      const markdown = match[1].trim();
      if (!markdown) continue;
      const pending = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/m.test(markdown);
      const checked = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/m.test(markdown);
      latest = {
        markdown,
        complete: mode !== "ask" && match[2] === "plan-complete" && checked && !pending,
        messageIndex: index,
      };
    }
  });
  return latest;
}

function normalizeStepText(text: string): string {
  return text
    .toLowerCase()
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function stepTokens(normalized: string): Set<string> {
  return new Set(normalized.split(/\s+/).filter((word) => word.length >= 2));
}

function tokenOverlap(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  return shared / Math.min(left.size, right.size);
}

function sharedTokenCount(left: Set<string>, right: Set<string>): number {
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  return shared;
}

/** Checks off checklist steps in `markdown` that match completed ACP plan entries. */
export function syncPlanFromAcpEntries(markdown: string, entries: readonly PlanEntry[]): string | null {
  if (!markdown.trim() || entries.length === 0) return null;
  const completedEntries = entries
    .map((entry, index) => ({ index, content: entry.content, status: entry.status, norm: normalizeStepText(entry.content) }))
    .filter((entry) => entry.status === "completed" && entry.norm.length > 0);
  if (completedEntries.length === 0) return null;

  const steps = checklist(markdown);
  const sameCount = steps.length === entries.length;
  let result = markdown;
  let changed = false;

  for (const [stepPosition, step] of steps.entries()) {
    if (step.done) continue;
    const stepNorm = normalizeStepText(step.label);
    if (!stepNorm) continue;
    const stepWords = stepTokens(stepNorm);

    let matched = false;
    if (sameCount) {
      const aligned = entries[stepPosition];
      if (aligned?.status === "completed") {
        const alignedNorm = normalizeStepText(aligned.content);
        const alignedWords = stepTokens(alignedNorm);
        if (
          alignedNorm === stepNorm ||
          (stepNorm.length >= 8 && alignedNorm.length >= 8 && (stepNorm.includes(alignedNorm) || alignedNorm.includes(stepNorm))) ||
          tokenOverlap(stepWords, alignedWords) >= 0.35
        ) {
          matched = true;
        }
      }
    }

    if (!matched) {
      for (const entry of completedEntries) {
        if (entry.norm === stepNorm) {
          matched = true;
          break;
        }
        if (stepNorm.length >= 8 && entry.norm.length >= 8 && (stepNorm.includes(entry.norm) || entry.norm.includes(stepNorm))) {
          matched = true;
          break;
        }
        const entryWords = stepTokens(entry.norm);
        const shared = sharedTokenCount(stepWords, entryWords);
        const overlap = tokenOverlap(stepWords, entryWords);
        if (overlap >= 0.6 && (shared >= 2 || (stepWords.size === 1 && entryWords.size === 1 && shared === 1))) {
          matched = true;
          break;
        }
      }
    }

    if (matched) {
      result = result.slice(0, step.offset) + "x" + result.slice(step.offset + 1);
      changed = true;
    }
  }

  return changed ? result : null;
}

function extractPlanBody(messages: readonly string[], allowOpenStream: boolean) {
  const reply = messages.join("\n\n");
  const proposed = allowOpenStream
    ? /<proposed_plan>([\s\S]+?)(?:<\/proposed_plan>|$)/i.exec(reply)
    : /<proposed_plan>([\s\S]+?)<\/proposed_plan>/i.exec(reply);
  const body = proposed?.[1].trim() ?? reply;
  const closedFence = /^(?:[^#`\r\n]*\r?\n)*```(?:md|markdown)?[ \t]*\r?\n([\s\S]*)\n```$/i.exec(body);
  const openFence = !closedFence && allowOpenStream
    ? /^(?:[^#`\r\n]*\r?\n)*```(?:md|markdown)?[ \t]*\r?\n([\s\S]*)$/i.exec(body)
    : null;
  const fenced = closedFence ?? openFence;
  const markdown = (fenced?.[1] ?? body).trim();
  const heading = /^(?:#{1,6}[ \t]+|\*\*|(?=Plan:))(?:(?:proposed|implementation|action|project) )*plan\b/im.exec(markdown);
  return { messages, proposed, fenced, markdown, heading };
}

/** Ignore progress messages and clarification-only turns. */
export function planMarkdown(items: readonly PlanItem[], turnId: string) {
  const messages = turnMessages(items, turnId);
  const { proposed, fenced, markdown, heading } = extractPlanBody(messages, false);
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

/** Extracts a live plan draft while Plan Mode is streaming, avoiding partial single-line flicker. */
export function streamingPlanMarkdown(items: readonly PlanItem[], turnId: string, existingMarkdown?: string): string | undefined {
  const explicit = planProgress(items, turnId, "plan");
  if (explicit) return explicit.markdown;
  const messages = turnMessages(items, turnId);
  if (messages.length === 0) return undefined;
  const { markdown, heading } = extractPlanBody(messages, true);
  if (!heading) return undefined;
  const candidate = markdown.slice(heading.index).trim();
  const lines = candidate.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const hasStructure = /^##\s+\S/m.test(candidate) || /^[ \t]*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+\S/m.test(candidate);
  if (existingMarkdown?.trim()) {
    if (!hasStructure || candidate.length < 60) return undefined;
    return candidate;
  }
  if (!hasStructure && lines.length < 3) return undefined;
  return candidate;
}

/** Computes any live plan update emitted mid-turn from explicit markers, Plan Mode streaming, or ACP checklist progress. */
export function livePlanUpdate(
  items: readonly PlanItem[],
  turnId: string,
  mode: string,
  currentMarkdown?: string,
): { markdown: string; source: "explicit" | "stream" | "acp" } | null {
  const explicit = planProgressWithIndex(items, turnId, mode);
  let latestPlanIndex = -1;
  let latestPlanEntries: readonly PlanEntry[] | undefined;
  items.forEach((item, index) => {
    if (item.turnId === turnId && item.kind === "plan" && Array.isArray(item.entries)) {
      latestPlanIndex = index;
      latestPlanEntries = item.entries;
    }
  });

  if (explicit) {
    let next = explicit.markdown;
    if (mode !== "plan" && latestPlanEntries && latestPlanIndex > explicit.messageIndex) {
      next = syncPlanFromAcpEntries(next, latestPlanEntries) ?? next;
    }
    if (next !== currentMarkdown) return { markdown: next, source: "explicit" };
    return null;
  }

  if (mode === "plan") {
    const streamed = streamingPlanMarkdown(items, turnId, currentMarkdown);
    if (streamed && streamed !== currentMarkdown) return { markdown: streamed, source: "stream" };
    return null;
  }

  if (currentMarkdown && latestPlanEntries) {
    const synced = syncPlanFromAcpEntries(currentMarkdown, latestPlanEntries);
    if (synced && synced !== currentMarkdown) return { markdown: synced, source: "acp" };
  }

  return null;
}
