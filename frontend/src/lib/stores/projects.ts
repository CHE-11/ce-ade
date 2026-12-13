import { create } from "zustand";
import type { Project, ProjectGroup } from "../../../../types/git";
import { patchAppSettings } from "../git-client";
import { fileName, newId, relativeTo, sameProject } from "../paths";
import { flushWorkspaceState, readState, writeState } from "../workspace-state";
import { useSettings } from "./settings";

const ACTIVE_KEY = "activeProject";
/** Same list as `projectGroups` in ce-ade.json. Restored when that file has none. */
const GROUPS_KEY = "projectGroups";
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
  add: (path: string) => Promise<Project>;
  /** Adds `path` to the list when it is missing, without changing the open project. */
  ensure: (path: string) => Promise<Project>;
  locate: (id: string, path: string) => Promise<void>;
  open: (id: string) => void;
  openAll: () => void;
  setAllProjectsPath: (path: string | null) => void;
  setGroupPath: (id: string, path: string) => void;
  close: () => void;
  remove: (id: string) => Promise<void>;
  togglePin: (id: string) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
  /** Creates an empty group and returns it. The name defaults to "New group". */
  createGroup: (name?: string) => Promise<ProjectGroup>;
  renameGroup: (id: string, name: string) => Promise<void>;
  /** Removes the group. Projects in it stay in the list. */
  removeGroup: (id: string) => Promise<void>;
  /** Puts a project in a group. `null` returns it to the top of the list. */
  moveToGroup: (projectId: string, groupId: string | null) => Promise<void>;
  /** Places `id` immediately before `beforeId`. A missing `beforeId` moves it to the end. */
  moveGroup: (id: string, beforeId: string | null) => Promise<void>;
};

const MAX_GROUP_NAME = 120;

function rememberGroups(groups: readonly ProjectGroup[]) {
  writeState(GROUPS_KEY, groups);
}

function readSavedGroups(): ProjectGroup[] {
  const saved = readState<unknown>(GROUPS_KEY, []);
  if (!Array.isArray(saved)) return [];
  const groups: ProjectGroup[] = [];
  for (const item of saved) {
    if (!item || typeof item !== "object") continue;
    const group = item as Partial<ProjectGroup>;
    if (typeof group.id !== "string" || typeof group.name !== "string") continue;
    const projectIds = Array.isArray(group.projectIds) ? group.projectIds.filter((id): id is string => typeof id === "string") : [];
    groups.push({ id: group.id, name: group.name, projectIds });
  }
  return groups;
}

async function persistProjects() {
  const { projects, groups, loaded } = useProjects.getState();
  if (!loaded) return;
  rememberGroups(groups);
  await flushWorkspaceState();
  if (useSettings.getState().settings?.shared === false) return;
  await patchAppSettings({ projects, projectGroups: groups });
}

async function persistGroups() {
  const { groups, loaded } = useProjects.getState();
  if (!loaded) return;
  rememberGroups(groups);
  await flushWorkspaceState();
  if (useSettings.getState().settings?.shared === false) return;
  await patchAppSettings({ projectGroups: groups });
}

/** Keeps each project in the first group that lists it, and drops ids that are not saved projects. */
export function cleanProjectGroups(groups: readonly ProjectGroup[], projects: readonly Project[]): ProjectGroup[] {
  if (!Array.isArray(groups)) return [];
  const ids = new Set(projects.map((project) => project.id));
  const seenGroups = new Set<string>();
  const seenProjects = new Set<string>();
  const next: ProjectGroup[] = [];
  for (const group of groups) {
    if (next.length >= 100) break;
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

/** Pinned projects stay first. Opening a project leaves it where it is. */
export function orderedProjects(projects: readonly Project[]) {
  return [...projects].sort((left, right) => {
    if (left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1;
    }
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
    const saved = readState<string | null>(ACTIVE_KEY, null);
    const active = projects.find((project) => project.id === saved) ?? null;
    const fromFile = cleanProjectGroups(groups ?? [], projects);
    const fromSession = cleanProjectGroups(readSavedGroups(), projects);
    const nextGroups = fromFile.length > 0 ? fromFile : fromSession;
    set({
      projects,
      groups: nextGroups,
      activeId: saved === ALL_PROJECTS_ID && projects.length > 1 ? ALL_PROJECTS_ID : nextGroups.some((group) => group.id === saved) ? saved : active?.localPath ? active.id : null,
      machineGuid,
      loaded: true,
    });
    rememberGroups(nextGroups);
    if (fromFile.length === 0 && nextGroups.length > 0) {
      void patchAppSettings({ projectGroups: nextGroups }).catch(() => undefined);
    }
  },
  add: async (path) => {
    const existing = get().projects.find((project) => project.localPath && sameProject(project.path, path));
    if (existing) {
      get().open(existing.id);
      return existing;
    }
    if (!get().machineGuid) throw new Error("This computer's Windows Machine GUID is unavailable.");
    const project: Project = {
      id: newId("project"),
      name: fileName(path),
      path,
      paths: [{ machineGuid: get().machineGuid, path }],
      localPath: true,
      pinned: false,
      lastOpenedAt: Date.now(),
    };
    const projects = [...get().projects, project];
    set({ projects, activeId: project.id });
    writeState(ACTIVE_KEY, project.id);
    await persistProjects();
    return project;
  },
  ensure: async (path) => {
    const existing = get().projects.find((project) => project.localPath && sameProject(project.path, path));
    if (existing) return existing;
    if (!get().machineGuid) throw new Error("This computer's Windows Machine GUID is unavailable.");
    const project: Project = {
      id: newId("project"),
      name: fileName(path),
      path,
      paths: [{ machineGuid: get().machineGuid, path }],
      localPath: true,
      pinned: false,
      lastOpenedAt: Date.now(),
    };
    const projects = [...get().projects, project];
    set({ projects });
    await persistProjects();
    return project;
  },
  locate: async (id, path) => {
    const machineGuid = get().machineGuid;
    if (!machineGuid) throw new Error("This computer's Windows Machine GUID is unavailable.");
    if (get().projects.some((project) => project.id !== id && project.localPath && sameProject(project.path, path))) {
      throw new Error("This folder is already saved as another project.");
    }
    const previous = get().projects;
    const projects = previous.map((project) => project.id === id ? {
      ...project,
      path,
      localPath: true,
      paths: [...project.paths.filter((entry) => entry.machineGuid.toLowerCase() !== machineGuid.toLowerCase()), { machineGuid, path }],
    } : project);
    set({ projects });
    try {
      await persistProjects();
    } catch (caught) {
      set({ projects: previous });
      throw caught;
    }
  },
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
    set({ activeId: null });
    writeState(ACTIVE_KEY, null);
  },
  remove: async (id) => {
    const projects = get().projects.filter((project) => project.id !== id);
    const groups = cleanProjectGroups(get().groups, projects);
    const activeId = get().activeId === id || (get().activeId === ALL_PROJECTS_ID && projects.length < 2) ? null : get().activeId;
    set({ projects, groups, activeId });
    writeState(ACTIVE_KEY, activeId);
    await persistProjects();
  },
  togglePin: async (id) => {
    const projects = get().projects.map((project) => (project.id === id ? { ...project, pinned: !project.pinned } : project));
    set({ projects });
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
    const groupPaths = { ...get().groupPaths };
    delete groupPaths[id];
    const activeId = get().activeId === id ? null : get().activeId;
    set({ groups: get().groups.filter((group) => group.id !== id), groupPaths, activeId });
    writeState(ACTIVE_KEY, activeId);
    await persistGroups();
  },
  moveToGroup: async (projectId, groupId) => {
    if (!get().projects.some((project) => project.id === projectId)) return;
    if (groupId && !get().groups.some((group) => group.id === groupId)) return;
    if (groupIdOf(get().groups, projectId) === groupId) return;
    const groups = get().groups.map((group) => {
      const projectIds = group.projectIds.filter((id) => id !== projectId);
      if (group.id === groupId) projectIds.push(projectId);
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
