import { create } from "zustand";
import { newId, projectKey } from "../paths";
import { readState, writeState } from "../workspace-state";

export type SkillScope = "project" | "always";

export type Skill = {
  id: string;
  name: string;
  /** When the agent should use this. */
  description: string;
  /** Instructions and information sent with agent messages. */
  body: string;
  enabled: boolean;
};

type SkillPatch = {
  name?: string;
  description?: string;
  body?: string;
  enabled?: boolean;
  scope?: SkillScope;
};

export const SKILL_LIMITS = {
  name: 80,
  description: 400,
  body: 12000,
  count: 40,
};

const ALWAYS_KEY = "agent-skills";

type SkillsStore = {
  ready: boolean;
  project: string | null;
  always: Skill[];
  projectSkills: Skill[];
  /** Loads saved skills. A repeat call for the same project keeps unsaved edits. */
  setProject: (project: string | null) => void;
  /** Returns the new id, or null when that list is full. */
  create: (scope: SkillScope) => string | null;
  update: (id: string, patch: SkillPatch) => void;
  remove: (id: string) => void;
};

function projectStorageKey(project: string) {
  return `agent-skills:${projectKey(project)}`;
}

function sameProjectScope(left: string | null, right: string | null) {
  if (!left || !right) return left === right;
  return projectKey(left) === projectKey(right);
}

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

/** Keeps skills an older file can still describe. A bad entry is skipped. */
function parseSkills(value: unknown): Skill[] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === "object" && Array.isArray((value as { skills?: unknown }).skills)
      ? (value as { skills: unknown[] }).skills
      : [];
  const skills: Skill[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || skills.some((skill) => skill.id === id)) continue;
    skills.push({
      id,
      name: text(record.name, SKILL_LIMITS.name),
      description: text(record.description, SKILL_LIMITS.description),
      body: text(record.body, SKILL_LIMITS.body),
      enabled: record.enabled !== false,
    });
  }
  return skills;
}

function saveSkills(key: string, skills: Skill[]) {
  writeState(key, { skills });
}

/** True when this skill is included in agent messages. */
export function skillIsSent(skill: Skill) {
  return skill.enabled && (skill.description.trim().length > 0 || skill.body.trim().length > 0);
}

export function useSentSkillCount() {
  return useSkills((state) => state.always.filter(skillIsSent).length + state.projectSkills.filter(skillIsSent).length);
}

function listedSkills(project: string | null) {
  const state = useSkills.getState();
  const current = Boolean(state.ready && project && state.project && projectKey(state.project) === projectKey(project));
  const always = state.ready ? state.always : parseSkills(readState(ALWAYS_KEY, null));
  const projectSkills = current ? state.projectSkills : project ? parseSkills(readState(projectStorageKey(project), null)) : [];
  return { always, projectSkills };
}

/** Enabled skills for `project`: ones saved for every project, then ones saved for this project. */
export function skillsForPrompt(project: string | null) {
  const { always, projectSkills } = listedSkills(project);
  return [...always, ...projectSkills].filter(skillIsSent);
}

/** Skills a `/name` command can name. Project skills come first. Includes skills that are off for ordinary messages. */
export function skillsCatalog(project: string | null) {
  const { always, projectSkills } = listedSkills(project);
  return [...projectSkills, ...always].filter((skill) => skill.description.trim().length > 0 || skill.body.trim().length > 0);
}

function skillBlock(skill: Skill) {
  const lines = [`### ${skill.name.trim() || "Untitled skill"}`];
  const description = skill.description.trim();
  const body = skill.body.trim();
  if (description) lines.push(description);
  if (body) lines.push(body);
  return lines.length > 1 ? lines.join("\n") : "";
}

/** Standing text placed ahead of the work-mode instruction. */
export function skillsPrompt(skills: Skill[], lead = "Skills and information from the user. Use them when they apply.") {
  const blocks = skills.map(skillBlock).filter(Boolean);
  if (blocks.length === 0) return "";
  return `${lead}\n\n${blocks.join("\n\n")}`;
}

function locate(always: Skill[], projectSkills: Skill[], id: string) {
  if (always.some((skill) => skill.id === id)) return "always" as const;
  if (projectSkills.some((skill) => skill.id === id)) return "project" as const;
  return null;
}

export const useSkills = create<SkillsStore>((set, get) => ({
  ready: false,
  project: null,
  always: [],
  projectSkills: [],
  setProject: (project) => {
    const next = project ?? null;
    if (get().ready && sameProjectScope(get().project, next)) return;
    set({
      ready: true,
      project: next,
      always: parseSkills(readState(ALWAYS_KEY, null)),
      projectSkills: next ? parseSkills(readState(projectStorageKey(next), null)) : [],
    });
  },
  create: (scope) => {
    const state = get();
    const target = scope === "project" && state.project ? "project" : "always";
    const list = target === "project" ? state.projectSkills : state.always;
    if (list.length >= SKILL_LIMITS.count) return null;
    const skill: Skill = { id: newId("skill"), name: "", description: "", body: "", enabled: true };
    if (target === "always") {
      const always = [...state.always, skill];
      set({ always });
      saveSkills(ALWAYS_KEY, always);
      return skill.id;
    }
    const projectSkills = [...state.projectSkills, skill];
    set({ projectSkills });
    if (state.project) saveSkills(projectStorageKey(state.project), projectSkills);
    return skill.id;
  },
  update: (id, patch) => {
    const state = get();
    const from = locate(state.always, state.projectSkills, id);
    if (!from) return;
    const current = (from === "always" ? state.always : state.projectSkills).find((skill) => skill.id === id);
    if (!current) return;
    const requested = patch.scope ?? from;
    const scope = requested === "project" && !state.project ? from : requested;
    if (scope !== from) {
      const destination = scope === "always" ? state.always : state.projectSkills;
      if (destination.length >= SKILL_LIMITS.count) return;
    }
    const next: Skill = {
      ...current,
      name: text(patch.name ?? current.name, SKILL_LIMITS.name),
      description: text(patch.description ?? current.description, SKILL_LIMITS.description),
      body: text(patch.body ?? current.body, SKILL_LIMITS.body),
      enabled: patch.enabled ?? current.enabled,
    };
    if (scope === from) {
      if (scope === "always") {
        const always = state.always.map((skill) => (skill.id === id ? next : skill));
        set({ always });
        saveSkills(ALWAYS_KEY, always);
        return;
      }
      const projectSkills = state.projectSkills.map((skill) => (skill.id === id ? next : skill));
      set({ projectSkills });
      if (state.project) saveSkills(projectStorageKey(state.project), projectSkills);
      return;
    }
    const always = scope === "always" ? [...state.always, next] : state.always.filter((skill) => skill.id !== id);
    const projectSkills = scope === "project" ? [...state.projectSkills, next] : state.projectSkills.filter((skill) => skill.id !== id);
    set({ always, projectSkills });
    saveSkills(ALWAYS_KEY, always);
    if (state.project) saveSkills(projectStorageKey(state.project), projectSkills);
  },
  remove: (id) => {
    const state = get();
    const from = locate(state.always, state.projectSkills, id);
    if (!from) return;
    if (from === "always") {
      const always = state.always.filter((skill) => skill.id !== id);
      set({ always });
      saveSkills(ALWAYS_KEY, always);
      return;
    }
    const projectSkills = state.projectSkills.filter((skill) => skill.id !== id);
    set({ projectSkills });
    if (state.project) saveSkills(projectStorageKey(state.project), projectSkills);
  },
}));
