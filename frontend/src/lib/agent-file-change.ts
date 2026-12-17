import { confirm } from "@tauri-apps/plugin-dialog";
import { reviewableText, sameFileText, type FileReview } from "./agent-file-review";
import { reviewPath } from "./agent-edits";
import { repoDiff } from "./git-client";
import { disposeDocument, reloadDocument } from "./monaco/documents";
import { filePath, sameProject } from "./paths";
import { sessionKey, useAgents } from "./stores/agents";
import { useEditor } from "./stores/editor";
import { messageOf } from "./tree";
import { deleteProjectPath, headFile, readTextFile, statPath, writeTextFile } from "./workbench-client";

export async function readReviewFile(project: string, path: string) {
  if (!reviewPath(path)) throw new Error("Invalid project file path.");
  const stat = await statPath(project, path);
  if (!stat.exists) return null;
  if (stat.folder) throw new Error("Open Review to inspect this folder.");
  const file = await readTextFile(project, path);
  reviewableText(file);
  return file;
}

type Target = { agent: string; session: string; changedAt?: number };

function stillCurrent(project: string, path: string, target?: Target) {
  const state = useAgents.getState();
  if (state.project !== project || useEditor.getState().project !== project) return false;
  if (target?.changedAt === undefined) return true;
  return state.states[sessionKey(target.agent, target.session)]?.changed[path] === target.changedAt;
}

/** A Git comparison includes any work predating the chat. Require explicit consent for that wider undo. */
export async function cancelAgentFileChange(
  project: string,
  path: string,
  review: FileReview,
  target?: Target,
  location?: { repo: string; path: string } | null,
) {
  const { oldText, newText, source } = review;
  if (!stillCurrent(project, path, target) || sameFileText(oldText, newText)) return;
  try {
    if (source !== "agent" || oldText === null) {
      const action = oldText === null ? `Move ${path} to the trash?`
        : source === "disk" ? `Restore ${path} to the recorded original? This can discard later edits.`
        : `Restore ${path} to Git HEAD? This replaces the entire working file.`;
      const scope = source === "head" || source === "untracked"
        ? "\n\nThis can discard work from before this chat. Staged changes stay in Git's index." : "";
      if (!await confirm(action + scope, { title: "Cancel file changes", kind: "warning" })) return;
    }
    if (source === "head") {
      const head = location && await headFile(location.repo, location.path);
      if (!head || head.missing || reviewableText(head) !== oldText) {
        throw new Error("Git HEAD changed. Reopen File Changes to refresh the comparison.");
      }
    }
    if (source === "untracked") {
      // headFile also reports missing on Git errors. Never infer creation from that alone.
      const status = location && await repoDiff(location.repo);
      if (!location || !status?.files.some(file => file.path === location.path && file.status === "untracked")) {
        throw new Error("Could not verify this file is untracked. Open Review to check its status.");
      }
    }
    const current = await readReviewFile(project, path);
    if (!stillCurrent(project, path, target)) return;
    if (current && !sameProject(current.path, filePath(project, reviewPath(path)!))) {
      throw new Error("The file resolves to another path. Open Review to check it.");
    }
    if (Object.values(useEditor.getState().docs).some(doc => doc.dirty && sameProject(doc.path, path))) {
      throw new Error("Save or discard unsaved editor changes before cancelling this edit.");
    }
    if (!sameFileText(current?.text ?? null, newText)) {
      throw new Error("The file changed since this comparison. Review the current file before cancelling.");
    }
    if (oldText === null) {
      await deleteProjectPath(project, path);
      if (useEditor.getState().project === project) disposeDocument(project, path);
    } else {
      const result = await writeTextFile({
        project, path, text: oldText,
        encoding: current?.encoding ?? "utf-8",
        eol: current?.eol ?? (oldText.includes("\r\n") ? "crlf" : "lf"),
        expectedMtimeMs: current?.mtimeMs ?? 0,
      });
      if (result.conflict) throw new Error("The file changed on disk. Review it before cancelling these changes.");
      const editor = useEditor.getState();
      if (editor.project === project && editor.docs[path] && !editor.docs[path].dirty) await reloadDocument(project, path);
    }
    if (stillCurrent(project, path, target)) useAgents.getState().clearChanged(target, path);
  } catch (caught) {
    if (useAgents.getState().project === project) useAgents.getState().showNotice(messageOf(caught));
  }
}
