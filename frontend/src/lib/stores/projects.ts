import { create } from "zustand";
import type { Project } from "../../../../types/git";
import { patchAppSettings } from "../git-client";
import { fileName, newId, relativeTo, sameProject } from "../paths";
import { readState, writeState } from "../workspace-state";

const ACTIVE_KEY = "activeProject";
export const ALL_PROJECTS_ID = "all-projects";

type ProjectsStore = {
  projects: Project[];
  activeId: string | null;
  allProjectsPath: string | null;
  loaded: boolean;
  /** Takes the saved list and restores the last active project. */
  hydrate: (projects: Project[]) => void;
  add: (path: string) => Promise<Project>;
  /** Adds `path` to the list when it is missing, without changing the open project. */
  ensure: (path: string) => Promise<Project>;
  open: (id: string) => void;
  openAll: () => void;
  setAllProjectsPath: (path: string | null) => void;
  close: () => void;
  remove: (id: string) => Promise<void>;
  togglePin: (id: string) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
};

function persist(projects: Project[]) {
  return patchAppSettings({ projects });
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
  activeId: null,
  allProjectsPath: null,
  loaded: false,
  hydrate: (projects) => {
    const saved = readState<string | null>(ACTIVE_KEY, null);
    const active = projects.find((project) => project.id === saved) ?? null;
    set({ projects, activeId: saved === ALL_PROJECTS_ID && projects.length > 1 ? ALL_PROJECTS_ID : active?.id ?? null, loaded: true });
  },
  add: async (path) => {
    const existing = get().projects.find((project) => sameProject(project.path, path));
    if (existing) {
      get().open(existing.id);
      return existing;
    }
    const project: Project = {
      id: newId("project"),
      name: fileName(path),
      path,
      pinned: false,
      lastOpenedAt: Date.now(),
    };
    const projects = [...get().projects, project];
    set({ projects, activeId: project.id });
    writeState(ACTIVE_KEY, project.id);
    await persist(projects);
    return project;
  },
  ensure: async (path) => {
    const existing = get().projects.find((project) => sameProject(project.path, path));
    if (existing) return existing;
    const project: Project = {
      id: newId("project"),
      name: fileName(path),
      path,
      pinned: false,
      lastOpenedAt: Date.now(),
    };
    const projects = [...get().projects, project];
    set({ projects });
    await persist(projects);
    return project;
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
  close: () => {
    set({ activeId: null });
    writeState(ACTIVE_KEY, null);
  },
  remove: async (id) => {
    const projects = get().projects.filter((project) => project.id !== id);
    const activeId = get().activeId === id || (get().activeId === ALL_PROJECTS_ID && projects.length < 2) ? null : get().activeId;
    set({ projects, activeId });
    writeState(ACTIVE_KEY, activeId);
    await persist(projects);
  },
  togglePin: async (id) => {
    const projects = get().projects.map((project) => (project.id === id ? { ...project, pinned: !project.pinned } : project));
    set({ projects });
    await persist(projects);
  },
  rename: async (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    const projects = get().projects.map((project) => (project.id === id ? { ...project, name: trimmed } : project));
    set({ projects });
    await persist(projects);
  },
}));

export function useActiveProject() {
  return useProjects((state) => state.projects.find((project) => project.id === state.activeId) ?? null);
}

export function useAllProjectsActive() {
  return useProjects((state) => state.activeId === ALL_PROJECTS_ID && state.projects.length > 1);
}

export function editorPathForFile(project: string, absolute: string) {
  const relative = relativeTo(project, absolute);
  if (relative !== null) return relative || null;
  const state = useProjects.getState();
  if (state.allProjectsPath && sameProject(project, state.allProjectsPath) && state.projects.some((item) => relativeTo(item.path, absolute) !== null)) return absolute;
  return null;
}
