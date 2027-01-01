import { create } from "zustand";
import type { Project, ProjectGroup } from "../../../../types/git";
import { bindProjectIdentity, resolveProjectIdentity, patchAppSettings } from "../git-client";
import { fileName, newId, relativeTo, sameProject } from "../paths";
import { foldersPresent } from "../workbench-client";
import { useLayout } from "./layout";
import { registerProjectState, registerSavedProjects, readState, writeState } from "../workspace-state";
import { equalSettings } from "../settings-sync";
import { movedSkillsPath } from "../skills-library";

const ACTIVE_KEY = "activeProject";
export const ALL_PROJECTS_ID = "all-projects";

type ProjectsStore = {
  projects: Project[];
  /** Sidebar groups. A group organizes projects in the app and is not a folder on disk. */
  groups: ProjectGroup[];
  activeId: string | null;
  allProjectsPath: string | null;
  groupPaths: Record<string, string>;
  loaded: boolean;
  machineGuid: string;
  /** Takes the saved list and restores the last active project and its groups. */
  hydrate: (projects: Project[], groups?: ProjectGroup[], machineGuid?: string) => void;
  reconcile: (projects: Project[], groups: ProjectGroup[]) => void;
  add: (path: string) => Promise<Project>;
  addRepoGroup: (parent: string, repos: string[]) => Promise<void>;
  /** Adds `path` to the list when it is missing, without changing the open project. */
  ensure: (path: string) => Promise<Project>;
  locate: (id: string, path: string) => Promise<Project>;
  open: (id: string) => void;
  openAll: () => void;
  setAllProjectsPath: (path: string | null) => void;
  setGroupPath: (id: string, path: string) => void;
  close: () => void;
  closeAll: () => Promise<void>;
  remove: (id: string | string[]) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
  /** Creates an empty group and returns it. The name defaults to "New group". */
  createGroup: (name?: string) => Promise<ProjectGroup>;
  renameGroup: (id: string, name: string) => Promise<void>;
  /** Removes the group. Projects in it stay in the list. */
  removeGroup: (id: string) => Promise<void>;
  /** Puts a project in a group. `null` returns it to the top of the list. */
  moveToGroup: (projectId: string | string[], groupId: string | null) => Promise<void>;
  /** Places `id` immediately before `beforeId`. A missing `beforeId` moves it to the end. */
  moveGroup: (id: string, beforeId: string | null) => Promise<void>;
};

// Explicit closure only. Changing the active project keeps background work alive.
let onClose: ((project: string) => void) | undefined;
export function onProjectClose(handler: (project: string) => void) {
  onClose = handler;
  return () => { if (onClose === handler) onClose = undefined; };
}

function closeRuntime(state: ProjectsStore, id: string | null) {
  if (!id) return;
  const path = id === ALL_PROJECTS_ID ? state.allProjectsPath
    : state.groupPaths[id] ?? state.projects.find(project => project.id === id && project.localPath)?.path;
  if (path) onClose?.(path);
}

const MAX_GROUP_NAME = 120;
const MAX_GROUPS = 100;

type CheckoutChoice = "original" | "switch" | "copy" | "cancel";
type Conflict = { original: string; path: string; choose: (choice: CheckoutChoice) => void };
export const useCheckoutConflict = create<{ conflict: Conflict | null }>(() => ({ conflict: null }));
const resolved = new Map<string, string>();
export function identityReady(id: string, path: string) {
  return resolved.get(id) === path;
}

function chooseCheckout(original: string, path: string) {
  return new Promise<CheckoutChoice>((resolve) => {
    useCheckoutConflict.setState({ conflict: { original, path, choose(choice) {
      useCheckoutConflict.setState({ conflict: null });
      resolve(choice);
    } } });
  });
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
let pending = Promise.resolve();

function register(path: string, locateId?: string): Promise<Project> {
  const result = pending.then(() => registerFolder(path, locateId));
  pending = result.then(() => undefined, () => undefined);
  return result;
}

async function registerFolder(path: string, locateId?: string): Promise<Project> {
  const initial = useProjects.getState();
  if (!initial.machineGuid) throw new Error("This computer's Windows Machine GUID is unavailable.");
  const local = initial.projects.find(p => p.localPath && sameProject(p.path, path));
  if (locateId && local && local.id !== locateId) throw new Error("This folder belongs to another project.");
  let source = locateId ? initial.projects.find(p => p.id === locateId) : local;
  if (locateId && !source) throw new Error("Project was removed.");
  const expected = source && uuid.test(source.id) ? source.id : undefined;
  const identity = await resolveProjectIdentity({ path, expected });
  let id = identity.id;
  let known = initial.projects.find(p => p.id === id);
  if (known && source && known !== source && locateId) throw new Error("This folder already has a project.");
  let previous = identity.previous ?? (known?.localPath ? known.path : readState<string | null>("checkout:" + id, null));
  if (!previous && source?.localPath) previous = source.path;
  if (previous && !sameProject(path, previous) && (await foldersPresent([previous]))[0]) {
    const choice = await chooseCheckout(previous, path);
    if (choice === "cancel") throw new Error("Project selection cancelled.");
    if (choice === "original") {
      path = previous;
      await resolveProjectIdentity({ path, expected: id });
    } else if (choice === "copy") {
      id = (await resolveProjectIdentity({ path, replace: id })).id;
      if (source === known && !sameProject(source?.path ?? "", path)) source = undefined;
      known = undefined;
      previous = null;
    }
  }
  const state = useProjects.getState();
  if (state.projects !== initial.projects) throw new Error("Projects changed. Please retry.");
  await bindProjectIdentity(path, id, previous);
  if (useProjects.getState().projects !== state.projects || useProjects.getState().groups !== state.groups) {
    throw new Error("Projects changed while linking this folder. Please retry.");
  }
  const lastPath = readState<string | null>("checkout:" + id, null);
  if (source === known && known?.localPath && sameProject(known.path, path)) {
    registerProjectState(id, path, lastPath ?? previous ?? undefined);
    writeState("checkout:" + id, path);
    resolved.set(id, path);
    return known;
  }
  const current = known ?? source ?? newProject(path, state.machineGuid, id);
  const machineGuid = state.machineGuid;
  const project: Project = { ...current, id, path, localPath: true,
    paths: [...current.paths.filter(p => p.machineGuid.toLowerCase() !== machineGuid.toLowerCase()), { machineGuid, path }] };
  const projects = state.projects.filter(p => p !== source || p === current)
    .map(p => p === current ? project : p);
  if (!projects.includes(project)) projects.push(project);
  const oldId = source?.id;
  const migrating = oldId && oldId !== id;
  if (migrating) project.legacyId = oldId;
  const groups = migrating ? cleanProjectGroups(state.groups.map(g => ({
    ...g, projectIds: g.projectIds.map(key => key === oldId ? id : key),
  })), projects) : state.groups;
  if (state.loaded) await patchAppSettings(migrating ? { projects, projectGroups: groups } : { projects });
  registerProjectState(id, path, lastPath ?? previous ?? undefined);
  writeState("checkout:" + id, path);
  resolved.set(id, path);
  const activeId = useProjects.getState().activeId;
  if (migrating) {
    writeState("project-alias:" + oldId, id);
    if (useLayout.getState().projectsExplorerProjectId === oldId) useLayout.getState().update({ projectsExplorerProjectId: id });
    if (activeId === oldId) writeState(ACTIVE_KEY, id);
  }
  useProjects.setState({ projects, groups: migrating ? groups : useProjects.getState().groups, activeId: activeId === oldId ? id : activeId });
  return project;
}

function newProject(path: string, machineGuid: string, id: string): Project {
  if (!machineGuid) throw new Error("This computer's Windows Machine GUID is unavailable.");
  return {
    id,
    name: fileName(path),
    path,
    paths: [{ machineGuid, path }],
    localPath: true,
    pinned: false,
    lastOpenedAt: Date.now(),
  };
}

async function persistProjects() {
  const { projects, loaded } = useProjects.getState();
  if (!loaded) return;
  // Rust normalizes membership on removal. A rename must not undo a remote move.
  await patchAppSettings({ projects });
}

async function persistGroups() {
  const { groups, loaded } = useProjects.getState();
  if (loaded) await patchAppSettings({ projectGroups: groups });
}

/** Keeps each project in the first group that lists it, and drops ids that are not saved projects. */
export function cleanProjectGroups(groups: readonly ProjectGroup[], projects: readonly Project[]): ProjectGroup[] {
  if (!Array.isArray(groups)) return [];
  const ids = new Set(projects.map((project) => project.id));
  const seenGroups = new Set<string>();
  const seenProjects = new Set<string>();
  const next: ProjectGroup[] = [];
  for (const group of groups) {
    if (next.length >= MAX_GROUPS) break;
    const id = group.id?.trim() ?? "";
    if (!id || seenGroups.has(id)) continue;
    seenGroups.add(id);
    const name = (group.name ?? "").trim().slice(0, MAX_GROUP_NAME) || "Group";
    const projectIds: string[] = [];
    for (const projectId of group.projectIds ?? []) {
      const trimmed = projectId.trim();
      if (!trimmed || !ids.has(trimmed) || seenProjects.has(trimmed)) continue;
      seenProjects.add(trimmed);
      projectIds.push(trimmed);
    }
    next.push({ id, name, projectIds });
  }
  return next;
}

function uniqueGroupName(groups: readonly ProjectGroup[], name?: string) {
  const base = (name?.trim() || "New group").slice(0, MAX_GROUP_NAME);
  const taken = new Set(groups.map((group) => group.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base} ${index}`.slice(0, MAX_GROUP_NAME);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

export function groupIdOf(groups: readonly ProjectGroup[], projectId: string) {
  return groups.find((group) => group.projectIds.includes(projectId))?.id ?? null;
}

export function orderedProjects(projects: readonly Project[]) {
  return [...projects].sort((left, right) => {
    return right.lastOpenedAt - left.lastOpenedAt || left.name.localeCompare(right.name);
  });
}

export const useProjects = create<ProjectsStore>((set, get) => ({
  projects: [],
  groups: [],
  activeId: null,
  allProjectsPath: null,
  groupPaths: {},
  loaded: false,
  machineGuid: "",
  hydrate: (projects, groups, machineGuid = "") => {
    const savedProjects = projects.filter(project => project.localPath && uuid.test(project.id));
    if (savedProjects.length) registerSavedProjects(savedProjects);
    const last = readState<string | null>(ACTIVE_KEY, null);
    const saved = last && (readState<string | null>("project-alias:" + last, null) ?? last);
    const active = projects.find((project) => project.id === saved)
      ?? projects.find(project => saved && project.legacyId === saved);
    if (active?.localPath && active.id !== last) writeState(ACTIVE_KEY, active.id);
    for (const project of savedProjects) {
      if (project.legacyId && useLayout.getState().projectsExplorerProjectId === project.legacyId) {
        useLayout.getState().update({ projectsExplorerProjectId: project.id });
      }
    }
    const nextGroups = cleanProjectGroups(groups ?? [], projects);
    set({
      projects,
      groups: nextGroups,
      activeId: saved === ALL_PROJECTS_ID && projects.length > 1 ? ALL_PROJECTS_ID : nextGroups.some((group) => group.id === saved) ? saved : active?.localPath ? active.id : null,
      machineGuid,
      loaded: true,
    });
  },
  reconcile: (projects, groups) => {
    const current = get();
    const next = cleanProjectGroups(groups, projects);
    const sameProjects = equalSettings(current.projects, projects);
    const sameGroups = equalSettings(current.groups, next);
    if (sameProjects && sameGroups) return;
    const id = current.activeId;
    const savedProjects = projects.filter(project => project.localPath && uuid.test(project.id));
    if (savedProjects.length) registerSavedProjects(savedProjects);
    const before = current.projects.find(project => project.id === id && project.localPath);
    const replacement = before && !uuid.test(before.id)
      ? savedProjects.find(project => sameProject(project.path, before.path)) : undefined;
    const activeId = id === ALL_PROJECTS_ID ? (projects.length > 1 ? id : null)
      : projects.some(p => p.id === id) || next.some(g => g.id === id) ? id : replacement?.id ?? null;
    const groupPaths = Object.fromEntries(Object.entries(current.groupPaths)
      .filter(([key]) => next.some(g => g.id === key)));
    set({ projects: sameProjects ? current.projects : projects, groups: sameGroups ? current.groups : next,
      activeId, groupPaths: equalSettings(current.groupPaths, groupPaths) ? current.groupPaths : groupPaths });
    if (id !== activeId) writeState(ACTIVE_KEY, activeId);
  },
  add: async (path) => {
    const before = get().activeId;
    const project = await register(path);
    if (get().activeId === before) get().open(project.id);
    return project;
  },
  addRepoGroup: async (parent, repos) => {
    if (!repos.length) return;
    const ids = new Set<string>();
    for (const path of repos) ids.add((await register(path)).id);
    const state = get();
    const projects = state.projects;
    // Membership distinguishes a repeated import from unrelated folders with the same name.
    const name = fileName(parent).trim().slice(0, MAX_GROUP_NAME);
    const existing = state.groups.find(group =>
      group.projectIds.some(id => ids.has(id)) &&
      (group.name === name || group.name.startsWith(name + " ") && /^\d+$/.test(group.name.slice(name.length + 1))));
    if (!existing && state.groups.length >= MAX_GROUPS) throw new Error("The project group limit has been reached.");
    const target = existing ?? { id: newId("group"), name: uniqueGroupName(state.groups, name), projectIds: [] };
    const groups = (existing ? state.groups : [...state.groups, target]).map(group => ({
      ...group,
      projectIds: group === target
        ? [...new Set([...group.projectIds, ...ids])]
        : group.projectIds.filter(id => !ids.has(id)),
    }));
    if (state.loaded) await patchAppSettings({ projects, projectGroups: groups });
    set({ projects, groups, activeId: target.id });
    writeState(ACTIVE_KEY, target.id);
  },
  ensure: (path) => register(path),
  locate: (id, path) => register(path, id),
  open: (id) => {
    set({ activeId: id });
    writeState(ACTIVE_KEY, id);
  },
  openAll: () => {
    if (get().projects.length < 2 || !get().allProjectsPath) return;
    set({ activeId: ALL_PROJECTS_ID });
    writeState(ACTIVE_KEY, ALL_PROJECTS_ID);
  },
  setAllProjectsPath: (path) => set({ allProjectsPath: path }),
  setGroupPath: (id, path) => set((state) =>
    !state.groups.some((group) => group.id === id) || state.groupPaths[id] === path
      ? state
      : { groupPaths: { ...state.groupPaths, [id]: path } },
  ),
  close: () => {
    closeRuntime(get(), get().activeId);
    set({ activeId: null });
    writeState(ACTIVE_KEY, null);
  },
  closeAll: async () => {
    const { projects, groups, loaded } = get();
    if (!loaded || (!projects.length && !groups.length)) return;
    const state = get();
    await patchAppSettings({ projects: [], projectGroups: [] });
    for (const project of [...projects, ...groups]) closeRuntime(state, project.id);
    closeRuntime(state, ALL_PROJECTS_ID);
    set({ projects: [], groups: [], activeId: null, allProjectsPath: null, groupPaths: {} });
    writeState(ACTIVE_KEY, null);
  },
  remove: async (id) => {
    const removed = new Set(Array.isArray(id) ? id : [id]);
    for (const projectId of removed) closeRuntime(get(), projectId);
    const projects = get().projects.filter((project) => !removed.has(project.id));
    if (projects.length < 2 && get().projects.length >= 2) closeRuntime(get(), ALL_PROJECTS_ID);
    const groups = cleanProjectGroups(get().groups, projects);
    const activeId = removed.has(get().activeId ?? "") || (get().activeId === ALL_PROJECTS_ID && projects.length < 2) ? null : get().activeId;
    set({ projects, groups, activeId });
    writeState(ACTIVE_KEY, activeId);
    await persistProjects();
  },
  rename: async (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    const projects = get().projects.map((project) => (project.id === id ? { ...project, name: trimmed } : project));
    set({ projects });
    await persistProjects();
  },
  createGroup: async (name) => {
    const group: ProjectGroup = {
      id: newId("group"),
      name: uniqueGroupName(get().groups, name),
      projectIds: [],
    };
    set({ groups: [...get().groups, group] });
    await persistGroups();
    return group;
  },
  renameGroup: async (id, name) => {
    const trimmed = name.trim().slice(0, MAX_GROUP_NAME);
    if (!trimmed) return;
    const groups = get().groups.map((group) => (group.id === id ? { ...group, name: trimmed } : group));
    set({ groups });
    await persistGroups();
  },
  removeGroup: async (id) => {
    closeRuntime(get(), id);
    const groupPaths = { ...get().groupPaths };
    delete groupPaths[id];
    const activeId = get().activeId === id ? null : get().activeId;
    set({ groups: get().groups.filter((group) => group.id !== id), groupPaths, activeId });
    writeState(ACTIVE_KEY, activeId);
    await persistGroups();
  },
  moveToGroup: async (projectId, groupId) => {
    const { groups: current, projects } = get();
    if (groupId && !current.some(group => group.id === groupId)) return;
    const requested = new Set(Array.isArray(projectId) ? projectId : [projectId]);
    const moving = new Set(projects.filter(project => requested.has(project.id)).map(project => project.id));
    for (const id of moving) {
      if (groupIdOf(current, id) === groupId) moving.delete(id);
    }
    if (!moving.size) return;
    const groups = current.map(group => {
      const projectIds = group.projectIds.filter(id => !moving.has(id));
      if (group.id === groupId) projectIds.push(...moving);
      return { ...group, projectIds };
    });
    set({ groups });
    await persistGroups();
  },
  moveGroup: async (id, beforeId) => {
    const groups = [...get().groups];
    const from = groups.findIndex((group) => group.id === id);
    if (from < 0) return;
    const [group] = groups.splice(from, 1);
    if (!group) return;
    const to = beforeId ? groups.findIndex((item) => item.id === beforeId) : groups.length;
    if (to < 0) return;
    groups.splice(to, 0, group);
    set({ groups });
    await persistGroups();
  },
}));

/** Relinks projects saved from the older shared skills folder, with their chats, once that folder has moved. */
export async function followSkillsLibrary(settingsFolder: string) {
  for (const project of useProjects.getState().projects) {
    const next = project.localPath ? movedSkillsPath(settingsFolder, project.path) : null;
    if (!next) continue;
    const [before, after] = await foldersPresent([project.path, next]);
    if (!before && after) await useProjects.getState().locate(project.id, next);
  }
}

export function useActiveProject() {
  return useProjects((state) => state.projects.find((project) => project.id === state.activeId) ?? null);
}

export function useAllProjectsActive() {
  return useProjects((state) => state.activeId === ALL_PROJECTS_ID && state.projects.length > 1);
}

export function workspaceProjects(path: string) {
  const state = useProjects.getState();
  if (state.allProjectsPath && sameProject(path, state.allProjectsPath)) return state.projects;
  const group = state.groups.find((item) => state.groupPaths[item.id] && sameProject(path, state.groupPaths[item.id]));
  return group ? state.projects.filter((project) => group.projectIds.includes(project.id)) : null;
}

export function editorPathForFile(project: string, absolute: string) {
  const relative = relativeTo(project, absolute);
  if (relative !== null) return relative || null;
  if (workspaceProjects(project)?.some((item) => relativeTo(item.path, absolute) !== null)) return absolute;
  return null;
}
