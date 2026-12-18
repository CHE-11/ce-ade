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

export function runnerShellKind(): ShellKind {
  return WINDOWS ? "powershell" : "posix";
}

export function fileRunCommand(workspace: string, path: string, language = "") {
  const folder = path.slice(0, -fileName(path).length);
  const directory = /^[a-z]:[\\/]$/i.test(folder) ? folder : dirName(path) || workspace;
  const extension = extensionOf(path);
  const executor = resolveExecutor(language, extension, useSettings.getState().codeRunner);
  if (!executor) throw new Error(extension ? `No run command for ${extension}. Add one in Settings, under Code Runner.` : "No run command for this file. Add one in Settings, under Code Runner.");
  const command = buildRunCommand(executor, { path, directory, workspace, shell: runnerShellKind() });
  if (!command) throw new Error("That run command is empty.");
  return { cwd: directory, title: `Run ${fileName(path)}`.slice(0, 80), command };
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
  let run: ReturnType<typeof fileRunCommand>;
  try {
    run = fileRunCommand(project, filePath(project, relative), doc?.language);
  } catch (caught) {
    notice(caught instanceof Error ? caught.message : String(caught));
    return;
  }
  const owner = projectKey(project);
  const previous = runnerTerminals.get(owner);
  if (previous && useTerminals.getState().terminals.some((terminal) => terminal.key === previous)) {
    useTerminals.getState().remove(previous);
  }
  const key = useTerminals.getState().add(project, run.cwd, { title: run.title, command: run.command });
  runnerTerminals.set(owner, key);
  revealTerminal(project, key);
}
