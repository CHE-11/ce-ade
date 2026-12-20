import { create } from "zustand";
import type { ChatProject } from "../../../types/agents";
import type { Project } from "../../../types/git";
import { sameProject } from "./paths";
import { readState, writeState } from "./workspace-state";

export const useProjectScopeRevision = create<number>(() => 0);

export function scopeKey(project: string, agent: string, session: string) {
  return `agent-projects:${project}\0${agent}\0${session}`;
}

export function chatProjects(key: string): ChatProject[] {
  const rows = readState<unknown>(key, []);
  return Array.isArray(rows) ? rows.filter(row => row && typeof row.id === "string" &&
    typeof row.path === "string" && (row.access === "read" || row.access === "edit")) : [];
}

export function saveChatProjects(key: string, rows: ChatProject[]) {
  writeState(key, rows.length ? rows : null);
  useProjectScopeRevision.setState(n => n + 1);
}

export function includeProjects(primary: string, agent: string, session: string, projects: Project[]) {
  const key = scopeKey(primary, agent, session);
  const rows = [...chatProjects(key)];
  for (const { id, localPath, path } of projects) {
    if (localPath && !sameProject(primary, path) && !rows.some(row => row.id === id || sameProject(row.path, path))) {
      rows.push({ id, path, access: "read" });
    }
  }
  saveChatProjects(key, rows);
}
