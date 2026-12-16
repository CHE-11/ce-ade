import { renameDocument } from "../../../lib/monaco/documents";
import { fileName, joinPath, projectKey, sameProject } from "../../../lib/paths";
import { useEditor } from "../../../lib/stores/editor";
import { messageOf } from "../../../lib/tree";
import { renameProjectPath, statPath } from "../../../lib/workbench-client";

export type BatchFile = { rootProject: string; relativePath: string };

function suffix(name: string, count: number) {
  const dot = name.lastIndexOf(".");
  const split = dot > 0 ? dot : name.length;
  return name.slice(0, split) + "_" + count + name.slice(split);
}

export async function batchRename(files: BatchFile[], text: string) {
  const names = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (names.length !== files.length || !files.length) {
    throw new Error('Expected ' + files.length + ' file names, found ' + names.length + '.');
  }
  for (const name of names) {
    if (/[\\/:<>"|?*\x00-\x1f]|\.$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) {
      throw new Error('Invalid file name “' + name + '”. Enter a file name without a folder.');
    }
  }

  const workspace = useEditor.getState().project;
  const sources = new Set<string>();
  const taken = new Set<string>();
  const steps = [];
  for (const [index, { rootProject: root, relativePath: from }] of files.entries()) {
    if (!root || !from) throw new Error("The project has changed.");
    const info = await statPath(root, from);
    if (!info.exists || info.folder) throw new Error(from + " is no longer a file.");
    const key = projectKey(joinPath(root, from));
    if (sources.has(key)) throw new Error("Duplicate file in the selection.");
    sources.add(key);
    if (names[index] === fileName(from)) taken.add(key);
    else steps.push({ root, from, name: names[index], folder: from.slice(0, from.lastIndexOf("/") + 1) });
  }

  // Reserve unchanged names first. Other sources can be reused, including in cycles.
  const plan = [];
  for (const { root, from, name, folder } of steps) {
    let to = folder + name;
    for (let count = 1; ; count++) {
      const key = projectKey(joinPath(root, to));
      if (!taken.has(key) && (sources.has(key) || !(await statPath(root, to)).exists)) {
        taken.add(key);
        break;
      }
      if (count >= 1000) throw new Error("No available name for " + name);
      to = folder + suffix(name, count);
    }
    const temp = folder + ".batch-rename-" + crypto.randomUUID();
    plan.push({ root, from, to, temp });
  }

  if (useEditor.getState().project !== workspace) throw new Error("The project has changed.");
  const history: { root: string; from: string; to: string }[] = [];
  async function move(root: string, from: string, to: string) {
    const path = (relative: string) => workspace && sameProject(workspace, root) ? relative : joinPath(root, relative);
    const editor = useEditor.getState();
    if (workspace && workspace === editor.project && editor.docs[path(to)]) {
      throw new Error("Close the existing tab for " + to + " before renaming.");
    }
    await renameProjectPath(root, from, to);
    history.push({ root, from, to });
    if (workspace && useEditor.getState().project === workspace) {
      editor.renamePath(path(from), path(to));
      await renameDocument(workspace, path(from), path(to));
    }
  }
  try {
    for (const { root, from, temp } of plan) await move(root, from, temp);
    for (const { root, temp, to } of plan) await move(root, temp, to);
  } catch (error) {
    // Undo final names before restoring originals so swaps can unwind safely.
    const failures = [];
    for (const { root, from, to } of history.slice().reverse()) {
      try {
        await move(root, to, from);
      } catch (cause) {
        failures.push(joinPath(root, to) + " → " + from + " (" + messageOf(cause) + ")");
      }
    }
    if (failures.length) throw new Error(messageOf(error) + " Could not restore " + failures.join(", "));
    throw error;
  }
}
