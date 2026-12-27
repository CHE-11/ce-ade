import type { Project } from "../../../types/git";
import { beginInteraction } from "./interaction-metrics";
import { confirmLeaveProject, usePrompts } from "./editor-actions";
import { messageOf } from "./tree";
import { runWhenIdle } from "./input-gate";
import { cachedDocsForProject, documentsChangedOnDisk, switchDocumentsProject } from "./monaco/documents";
import { listDirectory } from "./git-client";
import { joinPath, sameProject } from "./paths";
import { foldersPresent } from "./workbench-client";
import { sessionKey, useAgents, type OpenChat } from "./stores/agents";
import { chatTabInsertIndex, type ChatRef } from "./chat-tab-order";
import { dirtyPaths, tabIdentity, useEditor, type Tab } from "./stores/editor";
import { closeAgentFile } from "./standalone";
import { ALL_PROJECTS_ID, identityReady, useProjects } from "./stores/projects";

type FileTarget = { preview?: boolean; group?: string; line?: number; column?: number; endColumn?: number };

let switchSequence = 0;

/**
 * Points the editor and agent stores at `path`, immediately hydrating cached ready documents and revalidating them when idle.
 * `chat` is the one about to be shown, so the chat that was open last is not loaded first.
 */
export function bindProjectState(path: string | null, chat?: OpenChat) {
  switchDocumentsProject(path);
  const cachedDocs = path ? cachedDocsForProject(path) : {};
  useAgents.getState().setProject(path, chat);
  useEditor.getState().setProject(path, cachedDocs);
  const paths = path ? Object.keys(cachedDocs) : [];
  if (path && paths.length > 0) {
    runWhenIdle(() => void documentsChangedOnDisk(path, paths));
  }
}

function resolveProjectTarget(id: string): { path: string; mode: "all" | "group" | "project" } | null {
  const state = useProjects.getState();
  if (id === ALL_PROJECTS_ID) {
    const path = state.allProjectsPath;
    if (!path || state.projects.length < 2) return null;
    return { path, mode: "all" };
  }
  const group = state.groups.find((item) => item.id === id);
  if (group) {
    const path = state.groupPaths[id];
    if (!path) return null;
    return { path, mode: "group" };
  }
  const project = state.projects.find((item) => item.id === id);
  if (!project?.localPath) return null;
  return { path: project.path, mode: "project" };
}

function commitProjectSwitch(id: string, target: { path: string; mode: "all" | "group" | "project" }, chat?: OpenChat) {
  closeAgentFile();
  beginInteraction("project");
  if (target.mode === "all") useProjects.getState().openAll();
  else useProjects.getState().open(id);
  bindProjectState(target.path, chat);
}

/** Shows the Dashboard tab. An open standalone file would cover it. */
export function openDashboard() {
  closeAgentFile();
  useEditor.getState().openDashboard();
}

/** Opens a saved project synchronously when there are no unsaved edits; returns `null` if user confirmation is needed. */
export function openSavedProjectSyncIfClean(id: string, chat?: OpenChat): boolean | null {
  const target = resolveProjectTarget(id);
  if (!target) return false;
  if (target.mode === "project" && !identityReady(id, target.path)) return null;
  if (useProjects.getState().activeId === id) {
    closeAgentFile();
    switchSequence += 1;
    if (useEditor.getState().project !== target.path || useAgents.getState().project !== target.path) {
      beginInteraction("project");
      bindProjectState(target.path, chat);
    }
    return true;
  }
  if (dirtyPaths(useEditor.getState().docs).length > 0) return null;
  switchSequence += 1;
  commitProjectSwitch(id, target, chat);
  return true;
}

/** Only inspect direct children. Recursive workspace discovery would also import grandchildren. */
async function childRepos(parent: string) {
  const entries = await listDirectory(parent, "");
  const folders = entries.filter(entry => entry.kind === "folder" && entry.name !== ".git")
    .map(entry => joinPath(parent, entry.name));
  if (!folders.length) return [];
  const repos = await foldersPresent(folders.map(path => joinPath(path, ".git")));
  return folders.filter((_, index) => repos[index]);
}

export async function addProjectFolders(paths: string[], groupId?: string | null) {
  const imports = [];
  for (const path of paths) imports.push({ path, repos: await childRepos(path) });
  const state = useProjects.getState();
  const switching = imports.some(({ path, repos }) => repos.length > 0 ||
    !state.projects.some(item => item.localPath && item.id === state.activeId && sameProject(item.path, path)));
  if (switching && !(await confirmLeaveProject())) return;
  for (const { path, repos } of imports) {
    if (repos.length) {
      await useProjects.getState().addRepoGroup(path, repos);
    } else {
      const project = await useProjects.getState().add(path);
      if (groupId) await useProjects.getState().moveToGroup(project.id, groupId);
    }
  }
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
  switchSequence += 1;
  await useProjects.getState().add(last);
}

/** Opens a saved project. Returns false when unsaved work keeps the current one open. */
export async function openSavedProject(id: string, chat?: OpenChat) {
  const fast = openSavedProjectSyncIfClean(id, chat);
  if (fast !== null) return fast;
  const seq = ++switchSequence;
  if (!(await confirmLeaveProject())) return false;
  if (seq !== switchSequence) return false;
  const saved = resolveProjectTarget(id);
  if (saved?.mode === "project" && !identityReady(id, saved.path)) {
    const project = await useProjects.getState().ensure(saved.path).catch(error => {
      usePrompts.getState().setNotice(messageOf(error));
      return null;
    });
    if (!project) return false;
    if (seq !== switchSequence) return false;
    id = project.id;
  }
  const target = resolveProjectTarget(id);
  if (!target) return false;
  if (useProjects.getState().activeId === id) {
    closeAgentFile();
    if (useEditor.getState().project !== target.path || useAgents.getState().project !== target.path) {
      beginInteraction("project");
      bindProjectState(target.path, chat);
    }
    return true;
  }
  commitProjectSwitch(id, target, chat);
  return true;
}

/** Closes the open project and returns to the projects root. */
export async function closeSavedProject() {
  if (!useProjects.getState().activeId) return true;
  const seq = ++switchSequence;
  if (!(await confirmLeaveProject("close the project"))) return false;
  if (seq !== switchSequence) return false;
  useProjects.getState().close();
  return true;
}

function focusSavedProjectChat(agent: string, session: string, recordId?: string, treeChats?: readonly ChatRef[]) {
  useAgents.getState().select(agent, session, recordId);
  const editor = useEditor.getState();
  const group = editor.groups.find((item) => item.id === editor.activeGroup) ?? editor.groups[0];
  const groupTabs = group ? group.tabs.map((id) => editor.tabs[id]).filter((tab): tab is Tab => Boolean(tab)) : [];
  const index = treeChats ? chatTabInsertIndex(treeChats, { agent, session }, groupTabs) : undefined;
  editor.openAgent(agent, session, index !== undefined ? { index } : undefined);
}

/** Opens `project` and that agent chat. With `recordId`, its history loads without searching every saved chat. */
export async function openSavedProjectChat(
  project: Project,
  agent: string,
  session: string,
  signal?: AbortSignal,
  recordId?: string,
  treeChats?: readonly ChatRef[],
) {
  if (signal?.aborted) return;
  const chat = { agent, name: session, recordId };
  const fast = openSavedProjectSyncIfClean(project.id, chat);
  if (fast === false || (fast !== true && !(await openSavedProject(project.id, chat)))) return;
  if (!signal?.aborted) focusSavedProjectChat(agent, session, recordId, treeChats);
}

function focusSavedProjectTab(tab: Tab, recordId?: string) {
  const state = useEditor.getState();
  const identity = tabIdentity(tab);
  const match = state.tabs[tab.id] ?? Object.values(state.tabs).find((item) => tabIdentity(item) === identity);
  if (!match) return;
  const group = state.groups.find((item) => item.tabs.includes(match.id));
  state.activate(match.id, group?.id);
  if (match.kind === "agent" && state.project && sameProject(useAgents.getState().project ?? "", state.project)) {
    const agents = useAgents.getState();
    // The listed record is only a hint. A loaded chat already knows its own.
    const known = agents.states[sessionKey(match.agent, match.session)]?.recordId;
    agents.select(match.agent, match.session, known ? undefined : recordId);
  }
}

/** Opens `project` and focuses one of its editor tabs. `recordId` is the saved record of an agent tab, when it is listed. */
export async function openSavedProjectTab(project: Project, tab: Tab, recordId?: string) {
  const chat = tab.kind === "agent" ? { agent: tab.agent, name: tab.session, recordId } : undefined;
  const fast = openSavedProjectSyncIfClean(project.id, chat);
  if (fast === true) {
    focusSavedProjectTab(tab, recordId);
    return;
  }
  if (fast === false || !(await openSavedProject(project.id, chat))) return;
  focusSavedProjectTab(tab, recordId);
}

/** Opens a file that belongs to a saved project, switching to that project first. */
export async function openSavedProjectFile(projectPath: string, path: string, options: FileTarget = {}) {
  const match = useProjects.getState().projects.find((item) => item.localPath && sameProject(item.path, projectPath));
  if (!match) return;
  const fast = openSavedProjectSyncIfClean(match.id);
  if (fast === true) {
    useEditor.getState().openFile(path, options);
    return;
  }
  if (fast === false || !(await openSavedProject(match.id))) return;
  useEditor.getState().openFile(path, options);
}
