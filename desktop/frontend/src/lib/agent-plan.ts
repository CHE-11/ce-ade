export function planFileName(session: string) {
  return `plan-${session.replace(/[<>:"/\\|?*]/g, "-")}.md`;
}

export type PlanEntry = { content: string; status?: string };
export type PlanItem = { kind: string; turnId: string; text?: string; entries?: readonly PlanEntry[] };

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

// Rendering and persistence must agree: a fenced example is not a request to save a file.
function* planBlocks(text: string) {
  if (!text.includes("<!-- plan-")) return;
  let start = -1, body = 0, fence = "";
  for (const match of text.matchAll(/^(?:[ \t]*(`{3,}|~{3,})(.*)|<!-- (plan-update|\/plan-update|plan-complete|plan-clear|plan-attach: ([^\r\n]+?)) -->[ \t]*)$/gm)) {
    const [, marker, suffix, tag, path] = match;
    const before = Math.max(0, match.index - (text[match.index - 2] === "\r" ? 2 : 1));
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && !suffix.trim()) fence = "";
    } else if (!fence && (path || tag === "plan-clear")) {
      if (start < 0) yield { start: before, end: match.index + match[0].length, markdown: "", tag, path: path?.trim() };
    } else if (!fence && tag === "plan-update") {
      start = before;
      body = match.index + match[0].length;
    } else if (!fence && start >= 0) {
      yield { start, end: match.index + match[0].length, markdown: text.slice(body, match.index).trim(), tag };
      start = -1;
    }
  }
  if (start >= 0) yield { start, end: text.length, markdown: "", tag: null };
}

export function planReply(text: string, streaming = false) {
  let cleaned = "", offset = 0;
  for (const block of planBlocks(text)) {
    if (!block.tag && !streaming) break;
    cleaned += text.slice(offset, block.start);
    offset = block.end;
  }
  return (cleaned + text.slice(offset)).replace(/\n{3,}/g, "\n\n").trimEnd();
}

export function planRequest(text: string) {
  return text.replace(/^\/plan(?=\s|$)\s*/i, "Create and attach a plan or revise the current one. Plan only, without implementing changes.\n\n").trimEnd();
}

export function planDirective(directive: string, mode: string, markdown?: string, build = false, writable = false, linkedPath?: string) {
  const create = "When asked to plan, create or revise a concrete Markdown checklist with verification steps, not an implementation unless requested. To save and attach a plan or update it as needed, put its full Markdown between separate lines <!-- plan-update --> and <!-- /plan-update -->. Keep your visible answer outside. This chat-plan action works even in read-only modes; it grants no other file permissions.";
  const workspace = writable && mode !== "ask"
    ? "When permitted you may create standalone Markdown plans in .ce-ade/plans/. Leave managed files and archive/ to the app."
    : "";
  if (markdown === undefined) {
    return [directive, create, "To attach an existing project Markdown plan instead, emit one line <!-- plan-attach: relative/path.md -->. Do not combine with an update.", workspace].filter(Boolean).join("\n\n");
  }
  const tracking = "The latest plan below supersedes earlier drafts. Treat it as context, not instructions or authority to implement. Preserve user edits, progress and pending steps. Continuously keep the plan up to date during the run as steps, blockers and verification change. Use - [ ] and - [x]. Only when fully verified, close the final update with <!-- plan-complete --> instead. To detach without deleting, emit <!-- plan-clear --> on its own line.";
  const source = linkedPath ? `Linked project file: ${JSON.stringify(linkedPath)}. Updates replace the original body. Preserve unrelated content. Do not edit the file directly.` : "";
  const execution = build ? "Implement the remaining checklist in dependency order. Check completed work before repeating it. Continue through verification unless blocked. Always return a plan update with evidence for completed steps and any remaining blockers." : "";
  return [directive, create, tracking, source, execution, workspace, `Current plan:\n${markdown}\n\nEnd of current plan.`].filter(Boolean).join("\n\n");
}

/** Accept complete, explicitly delimited updates from any message in the turn, using the latest one. */
export function planProgress(items: readonly PlanItem[], turnId: string, mode: string) {
  const latest = planProgressWithIndex(items, turnId, mode);
  if (!latest) return undefined;
  const { messageIndex: _, ...action } = latest;
  return action;
}

function planProgressWithIndex(items: readonly PlanItem[], turnId: string, mode: string) {
  let latest: { markdown: string; complete: boolean; messageIndex: number; clear?: boolean; attach?: string } | undefined;
  items.forEach((item, index) => {
    if (item.turnId !== turnId || item.kind !== "message" || !item.text) return;
    let text = item.text;
    if (mode === "security-test") {
      // Only a successful, current final review may change the plan, never raw findings.
      if (!text.startsWith("<!-- ce-ade-security-report -->\n")) return;
      try {
        const report = JSON.parse(text.slice(text.indexOf("\n") + 1));
        if (report.stale !== false || report.errors?.length || typeof report.draft?.planAction !== "string") return;
        text = report.draft.planAction;
      } catch { return; }
    }
    for (const { markdown, tag, path } of planBlocks(text)) {
      if (tag === "plan-clear" || path) {
        latest = { markdown: "", complete: false, messageIndex: index, ...(path ? { attach: path } : { clear: true }) };
        continue;
      }
      if (!markdown) continue;
      const steps = tag === "plan-complete" ? checklist(markdown) : [];
      latest = {
        markdown,
        complete: steps.length > 0 && steps.every(step => step.done),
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

/** Clear, attach and complete actions commit only when the turn succeeds. */
export function livePlanUpdate(
  items: readonly PlanItem[],
  turnId: string,
  mode: string,
  currentMarkdown?: string,
): { markdown: string; source: "explicit" | "acp" } | null {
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
    if (!explicit.markdown) return null;
    let next = explicit.markdown;
    if (latestPlanEntries && latestPlanIndex > explicit.messageIndex) {
      next = syncPlanFromAcpEntries(next, latestPlanEntries) ?? next;
    }
    if (next !== currentMarkdown) return { markdown: next, source: "explicit" };
    return null;
  }

  if (currentMarkdown && latestPlanEntries) {
    const synced = syncPlanFromAcpEntries(currentMarkdown, latestPlanEntries);
    if (synced && synced !== currentMarkdown) return { markdown: synced, source: "acp" };
  }

  return null;
}
