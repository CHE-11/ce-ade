import type { Project } from "../../../types/git";
import { beginInteraction } from "./interaction-metrics";
import { confirmLeaveProject } from "./editor-actions";
import { switchDocumentsProject } from "./monaco/documents";
import { sameProject } from "./paths";
import { useAgents } from "./stores/agents";
import { tabIdentity, useEditor, type Tab } from "./stores/editor";
import { ALL_PROJECTS_ID, useProjects } from "./stores/projects";

type FileTarget = { preview?: boolean; group?: string; line?: number; column?: number; endColumn?: number };

/** Points the editor and agent stores at `path` before a tab opens, so a later project effect does not restore something else. */
function bindProject(path: string) {
  switchDocumentsProject(path);
  useEditor.getState().setProject(path);
  useAgents.getState().setProject(path);
}

let opening = Promise.resolve();

/** Adds the folders to this window. The last one becomes the current project unless unsaved work stays put. */
export function openCommandFolders(folders: string[]) {
  if (folders.length === 0) return opening;
  const run = opening.then(() => openCommandFoldersNow(folders));
  opening = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function openCommandFoldersNow(folders: string[]) {
  const last = folders[folders.length - 1];
  if (!last) return;
  for (const path of folders.slice(0, -1)) {
    await useProjects.getState().ensure(path);
  }
  const state = useProjects.getState();
  const existing = state.projects.find((project) => project.localPath && sameProject(project.path, last));
  if ((!existing || existing.id !== state.activeId) && !(await confirmLeaveProject())) {
    await useProjects.getState().ensure(last);
    return;
  }
  await useProjects.getState().add(last);
}

/** Opens a saved project. Returns false when unsaved work keeps the current one open. */
export async function openSavedProject(id: string) {
  if (id === ALL_PROJECTS_ID) {
    const state = useProjects.getState();
    const path = state.allProjectsPath;
    if (!path || state.projects.length < 2) return false;
    if (state.activeId !== id && !(await confirmLeaveProject())) return false;
    state.openAll();
    beginInteraction("project");
    bindProject(path);
    return true;
  }
  const group = useProjects.getState().groups.find((item) => item.id === id);
  if (group) {
    const state = useProjects.getState();
    const path = state.groupPaths[id];
    if (!path) return false;
    if (state.activeId !== id && !(await confirmLeaveProject())) return false;
    state.open(id);
    beginInteraction("project");
    bindProject(path);
    return true;
  }
  const project = useProjects.getState().projects.find((item) => item.id === id);
  if (!project?.localPath) return false;
  if (id === useProjects.getState().activeId) return true;
  if (!(await confirmLeaveProject())) return false;
  useProjects.getState().open(id);
  beginInteraction("project");
  bindProject(project.path);
  return true;
}

/** Closes the open project and returns to the projects root. */
export async function closeSavedProject() {
  if (!useProjects.getState().activeId) return true;
  if (!(await confirmLeaveProject("close the project"))) return false;
  useProjects.getState().close();
  return true;
}

/** Opens `project` and that agent chat. */
export async function openSavedProjectChat(project: Project, agent: string, session: string) {
  if (!(await openSavedProject(project.id))) return;
  useAgents.getState().select(agent, session);
  useEditor.getState().openAgent(agent, session);
}

/** Opens `project` and focuses one of its editor tabs. */
export async function openSavedProjectTab(project: Project, tab: Tab) {
  if (!(await openSavedProject(project.id))) return;
  const state = useEditor.getState();
  const identity = tabIdentity(tab);
  const match = Object.values(state.tabs).find((item) => tabIdentity(item) === identity);
  if (!match) return;
  const group = state.groups.find((item) => item.tabs.includes(match.id));
  useEditor.getState().activate(match.id, group?.id);
}

/** Opens a file that belongs to a saved project, switching to that project first. */
export async function openSavedProjectFile(projectPath: string, path: string, options: FileTarget = {}) {
  const match = useProjects.getState().projects.find((item) => item.localPath && sameProject(item.path, projectPath));
  if (!match || !(await openSavedProject(match.id))) return;
  useEditor.getState().openFile(path, options);
}
