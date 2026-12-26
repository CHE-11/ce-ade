import { create } from "zustand";
import type { TurnCapture } from "../../../types/git";
import type { TranscriptItem } from "./stores/agents";
import { editedPaths, reviewPath } from "./agent-edits";
import { joinPath, relativeTo, sameProject } from "./paths";
import { observed, ordered, type ChangeFile, type ChangeSet } from "./changes-model";

type Turn = ChangeSet & { agent: string; session: string; record?: string | null; label: string; size: number };
export const useTurns = create<{ turns: Turn[] }>(() => ({ turns: [] }));
const jobs = new Map<string, () => void>();
const jobKey = (turn: Turn) => JSON.stringify([turn.project, turn.revision]);
const maxText = 24 * 1024 * 1024;

export function forgetTurns(project: string, agent: string, session: string) {
  useTurns.setState(({ turns }) => ({ turns: turns.filter(t => {
    if (t.project !== project || t.agent !== agent || t.session !== session) return true;
    jobs.get(jobKey(t))?.();
    return false;
  }) }));
}

export function rememberTurn(project: string, agent: string, session: string, revision: string,
  label: string, files: ChangeFile[], partial: boolean, record?: string | null) {
  // Transcript fallbacks can exceed the native capture budget on their own.
  let size = 0;
  const retained = files.map(file => {
    const length = (file.pair?.before?.length ?? 0) + (file.pair?.after?.length ?? 0);
    if (size + length > maxText) {
      partial = true;
      return { ...file, pair: undefined, error: "Turn comparison exceeds the memory limit" };
    }
    size += length;
    return file;
  });
  const turn: Turn = { project, agent, session, record, mode: "turn", revision,
    label: label.slice(0, 80), files: ordered(retained), size, partial };
  const key = jobKey(turn);
  const turns = [turn];
  let used = size;
  for (const old of useTurns.getState().turns) {
    if (jobKey(old) === key || turns.length >= 64 || used + old.size > maxText) {
      jobs.get(jobKey(old))?.();
    } else { turns.push(old); used += old.size; }
  }
  useTurns.setState({ turns });
  if (!turn.files.some(f => f.pair)) return;
  // Keep only one background statistics job queued per turn.
  let stopped = false;
  let cancel: (() => void) | undefined;
  const dispose = () => {
    stopped = true;
    cancel?.();
    if (jobs.get(key) === dispose) jobs.delete(key);
  };
  jobs.set(key, dispose);
  void import("./diff-jobs").then(({ requestDiff }) => {
    if (stopped) return;
    const pending = turn.files.filter(f => f.pair);
    const next = () => {
      if (stopped) return;
      const file = pending.shift();
      if (!file?.pair) { jobs.delete(key); return; }
      cancel = requestDiff("stats", file.pair.before ?? "", file.pair.after ?? "", counts => {
        if (stopped) return;
        useTurns.setState(state => ({ turns: state.turns.map(t => t.project !== project || t.revision !== revision ? t :
          { ...t, files: t.files.map(f => f.pair === file.pair ? { ...f, ...counts } : f) }) }));
        next();
      }, next);
    };
    next();
  }).catch(dispose);
}

// Tool metadata is corroborating evidence only if both complete versions agree.
// Replacements or paths alone cannot distinguish another writer's edits.
export function corroborate(revision: string, project: string, items: TranscriptItem[]) {
  const turn = useTurns.getState().turns.find(t=>t.revision===revision && t.project===project);
  if (!turn || turn.partial) return;
  const reports = new Map(reportedFiles(project,items.filter(i=>i.turnId===revision)).map(f=>[f.path,f]));
  const replacements = new Map<ChangeFile,ChangeFile>();
  for (const file of turn.files) {
    if (file.repo!==project || !file.pair || file.scope!=="Observed") continue;
    const report=reports.get(file.path);
    if (!report?.pair || report.status==="excerpt") continue;
    if (file.pair.before===report.pair.before && file.pair.after===report.pair.after)
      replacements.set(file,{...file,confirmed:true});
  }
  if (replacements.size) useTurns.setState(state=>({turns:state.turns.map(t=>t!==turn?t:
    {...turn,files:turn.files.map(f=>replacements.get(f)??f)})}));
}

export function capturedFiles(capture: TurnCapture) {
  const files = capture.files.map(f => observed(f.repo, f.path, f.pair ?? undefined, f.error ?? undefined));
  const removed = new Map<string, ChangeFile | null>();
  for (const f of files) if (f.status === "deleted" && f.pair?.before) {
    const k = f.repo + "\0" + f.pair.before;
    removed.set(k, removed.has(k) ? null : f);
  }
  const merged = new Set<ChangeFile>();
  for (const f of files) if (f.status === "added" && f.pair?.after) {
    const source = removed.get(f.repo + "\0" + f.pair.after);
    if (!source || merged.has(source)) continue;
    merged.add(source);
    f.status = "renamed";
    f.previousPath = source.path;
    f.pair = { before: source.pair!.before, after: f.pair.after };
  }
  return files.filter(f => !merged.has(f));
}

/** Project-relative path for a captured file, or null when it sits outside the project. */
export function turnProjectPath(project: string, file: Pick<ChangeFile, "repo" | "path">) {
  const path = reviewPath(file.path);
  if (!path) return null;
  if (sameProject(file.repo, project)) return path;
  const relative = relativeTo(project, joinPath(file.repo, path));
  return relative ? reviewPath(relative) : null;
}

/** Full before/after text from a turn capture. A missing after-image stays unset so the card can read disk. */
export function capturedFileDiff(file: Pick<ChangeFile, "pair">) {
  if (!file.pair) return null;
  return { oldText: file.pair.before, newText: file.pair.after ?? undefined };
}

export function reportedFiles(project: string, items: TranscriptItem[]) {
  const files = new Map<string, ChangeFile>();
  const relative = (path: string) => reviewPath(relativeTo(project, path) ?? path);
  for (const item of items) {
    if (item.kind !== "tool" || item.status !== "completed") continue;
    const complete = new Set<string>();
    for (const diff of item.content) {
      if (diff.type !== "diff" || !diff.path) continue;
      const path = relative(diff.path);
      if (!path) continue;
      const last = files.get(path);
      const before = last ? last.pair?.before : diff.oldText;
      if (before === undefined || diff.newText === undefined ||
        (last?.pair && last.pair.after !== diff.oldText)) continue;
      files.set(path, { ...observed(project, path, { before, after: diff.newText }), scope: "Tool" });
      complete.add(path);
    }
    for (const raw of editedPaths(item)) {
      const path = relative(raw);
      if (!path || complete.has(path)) continue;
      const input = item.rawInput as Record<string,unknown> | undefined;
      if (input && typeof input.old_string === "string" && typeof input.new_string === "string" &&
          [input.path,input.file_path,input.filePath].includes(raw) && !files.has(path)) {
        // Provider replacements may be fragments. Never treat these as a full file or offer restoration.
        files.set(path, { ...observed(project,path,{before:input.old_string,after:input.new_string}), scope:"Tool", status:"excerpt" });
      } else files.set(path, { ...observed(project, path, undefined, "No recorded comparison"), scope: "Tool" });
    }
  }
  return [...files.values()].filter(f => !f.pair || f.pair.before !== f.pair.after);
}
