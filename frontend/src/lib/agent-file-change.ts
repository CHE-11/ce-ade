import { disposeDocument, reloadDocument } from "./monaco/documents";
import { useAgents } from "./stores/agents";
import { messageOf } from "./tree";
import { deleteProjectPath, readTextFile, statPath, writeTextFile } from "./workbench-client";

/** Restores a file to the text it had before an agent edit, then drops it from that chat's review list. */
export async function cancelAgentFileChange(
  project: string,
  path: string,
  oldText: string | null | undefined,
  target?: { agent: string; session: string },
) {
  if (oldText === undefined) return;
  try {
    if (oldText === null) {
      const current = await statPath(project, path);
      if (current.exists) await deleteProjectPath(project, path);
      disposeDocument(project, path);
    } else {
      const current = await readTextFile(project, path);
      if (current.binary || current.tooLarge) throw new Error("This file cannot be restored from the text diff.");
      const result = await writeTextFile({ project, path, text: oldText, encoding: current.encoding, eol: current.eol, expectedMtimeMs: current.mtimeMs });
      if (result.conflict) throw new Error("The file changed on disk. Review it before cancelling these changes.");
      await reloadDocument(project, path);
    }
    useAgents.getState().clearChanged(target, path);
  } catch (caught) {
    useAgents.getState().showNotice(messageOf(caught));
  }
}
