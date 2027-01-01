import { useEditor } from "./stores/editor";
import { useTasks } from "./stores/tasks";
import { useWorkspace } from "./stores/workspace";
import { useAgents } from "./stores/agents";
import { projectKey } from "./paths";
import { messageOf } from "./tree";
import { statPath, writeTextFile } from "./workbench-client";

const TASKS_TEMPLATE = `# Each task is a name, a shell command, and a color.
# Keys follow VS Code tasks.json: dependsOn, dependsOrder, group, detail,
# isBackground, readyPattern, mcpServer, options (cwd, env), and presentation (group, reveal, close).
# Tasks with the same presentation.group open side by side in one split terminal.
# Set showInStatusBar: false to keep a task off the status bar.
# These tasks are exposed to the agent as the tasks MCP.

"Dev":
  command: "pnpm dev"
  color: "#cef413"
  group: build
`;

export async function openTaskConfiguration(project: string, onError = (message: string) => useAgents.getState().showNotice(message)) {
  try {
    const preferred = ".ce-ade/tasks.yml";
    const alternate = ".ce-ade/tasks.yaml";
    const path = (await statPath(project, preferred)).exists
      ? preferred
      : (await statPath(project, alternate)).exists
        ? alternate
        : null;
    if (!path) {
      await writeTextFile({ project, path: preferred, text: TASKS_TEMPLATE, encoding: "utf-8", eol: "lf", expectedMtimeMs: null });
    }
    if (projectKey(useEditor.getState().project ?? "") !== projectKey(project)) return;
    useEditor.getState().openFile(path ?? preferred);
    await Promise.all([
      useTasks.getState().load(project),
      useWorkspace.getState().discover(project, true),
    ]);
  } catch (caught) {
    onError(messageOf(caught));
  }
}
