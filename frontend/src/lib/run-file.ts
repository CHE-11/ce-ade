import { saveFile, usePrompts } from "./editor-actions";
import { buildRunCommand, extensionOf, resolveExecutor, type ShellKind } from "./code-runner";
import { dirName, fileName, filePath, projectKey } from "./paths";
import { useEditor } from "./stores/editor";
import { useLayout } from "./stores/layout";
import { useSettings } from "./stores/settings";
import { useTerminals } from "./stores/terminals";

const WINDOWS = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

/** The terminal opened by Run, per project, so the next run replaces it. */
const runnerTerminals = new Map<string, string>();

function shellKind(): ShellKind {
  return WINDOWS ? "powershell" : "posix";
}

function notice(text: string) {
  usePrompts.getState().setNotice(text);
}

function revealTerminal(project: string, key: string) {
  const layout = useLayout.getState();
  if (!layout.bottomOpen || layout.bottomTab !== "terminal" || layout.bottomCollapsed || layout.zen) {
    layout.update({ bottomOpen: true, bottomTab: "terminal", bottomCollapsed: false, zen: false });
  }
  useTerminals.getState().activate(project, key);
}

/**
 * Saves the active file in `groupId` when it has unsaved edits, then runs it
 * in the integrated terminal. `groupId` defaults to the focused editor group.
 */
export async function runEditorFile(project: string, groupId?: string) {
  const editor = useEditor.getState();
  const group = editor.groups.find((item) => item.id === (groupId ?? editor.activeGroup)) ?? editor.groups[0];
  const tab = group?.active ? editor.tabs[group.active] : null;
  if (!project || tab?.kind !== "file") {
    notice("Open a file to run it.");
    return;
  }
  const relative = tab.path;
  const doc = editor.docs[relative];
  if (doc?.deleted) {
    notice("That file is not on disk.");
    return;
  }
  if (doc?.dirty) {
    const outcome = await saveFile(relative);
    if (outcome !== "saved") {
      if (outcome === "skipped") notice("Save the file before running it.");
      return;
    }
  }
  const absolute = filePath(project, relative);
  const directory = dirName(absolute) || project;
  const settings = useSettings.getState().codeRunner;
  const executor = resolveExecutor(doc?.language ?? "", extensionOf(absolute), settings);
  if (!executor) {
    const extension = extensionOf(absolute);
    notice(extension ? `No run command for ${extension}. Add one in Settings, under Code Runner.` : "No run command for this file. Add one in Settings, under Code Runner.");
    return;
  }
  const command = buildRunCommand(executor, { path: absolute, directory, workspace: project, shell: shellKind() });
  if (!command) {
    notice("That run command is empty.");
    return;
  }
  const owner = projectKey(project);
  const previous = runnerTerminals.get(owner);
  if (previous && useTerminals.getState().terminals.some((terminal) => terminal.key === previous)) {
    useTerminals.getState().remove(previous);
  }
  const key = useTerminals.getState().add(project, directory, { title: `Run ${fileName(absolute)}`.slice(0, 80), command });
  runnerTerminals.set(owner, key);
  revealTerminal(project, key);
}
