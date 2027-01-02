import { create } from "zustand";
import type { SkillEntry, SkillRoots, SkillScope } from "../../../../types/workbench";
import { projectKey } from "../paths";
import { messageOf } from "../tree";
import { readTextFile, listSkills, readSkillBody, writeTextFile } from "../workbench-client";
import { readState, stateEntries, writeState } from "../workspace-state";

export type { SkillScope };

/** A skill folder plus whether it is sent with agent messages. */
export type Skill = SkillEntry & { id: string; linked?: boolean };

export const SKILL_FILE = "SKILL.md";
/** Where project skills live, relative to the project. */
export const PROJECT_SKILLS_DIR = ".ce-ade/skills";
const BODY_LIMIT = 12000;

/** Workspace-state keys whose older JSON skills were already written out as folders. */
const MIGRATED_KEY = "agent-skills-migrated";
const LEGACY_ALWAYS_KEY = "agent-skills";

type SkillsStore = {
  ready: boolean;
  loading: boolean;
  project: string | null;
  roots: SkillRoots | null;
  skills: Skill[];
  rootSkills: Skill[];
  error: string | null;
  saving: boolean;
  /** Loads skills for a project. A repeat call for the same project does nothing. */
  setProject: (project: string | null) => void;
  refresh: () => Promise<void>;
  setEnabled: (selection: Skill | Skill[], enabled: boolean) => Promise<void>;
};

function legacyProjectKey(project: string) {
  return `agent-skills:${projectKey(project)}`;
}

function sameProjectScope(left: string | null, right: string | null) {
  if (!left || !right) return left === right;
  return projectKey(left) === projectKey(right);
}

/** Stable identity for a skill folder. Project skills are keyed per project. */
export function skillKey(project: string | null, scope: SkillScope, folder: string) {
  return scope === "project" && project ? `project:${projectKey(project)}/${folder}` : `${scope}/${folder}`;
}

/** Where a file inside a skill is written: the project (for project skills) or the settings skills folder. */
export function skillFileTarget(roots: SkillRoots, project: string | null, scope: SkillScope, relative: string) {
  const inner = relative.replace(/^\/+/, "");
  if (scope === "project") {
    if (!project) throw new Error("Open a project to use its skills.");
    return { base: project, path: inner ? `${PROJECT_SKILLS_DIR}/${inner}` : PROJECT_SKILLS_DIR };
  }
  return { base: roots[scope], path: inner };
}

/** Folder name for a skill name: lowercase letters, digits, and hyphens. */
export function skillFolderName(name: string) {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "skill"
  );
}

export function uniqueFolder(base: string, taken: Set<string>) {
  const lower = new Set([...taken].map((name) => name.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  for (let index = 2; ; index += 1) {
    const next = `${base}-${index}`;
    if (!lower.has(next.toLowerCase())) return next;
  }
}

function yamlValue(value: string) {
  const flat = value.replace(/\s+/g, " ").trim();
  return /^[A-Za-z0-9][\w .,()/'-]*$/.test(flat) && !/:\s/.test(flat) ? flat : JSON.stringify(flat);
}

/** SKILL.md text for a skill created in ce-ade. */
export function skillMarkdown(name: string, description: string, body: string, enabled = false) {
  const text = body.trim();
  return `---\nname: ${yamlValue(name)}\ndescription: ${yamlValue(description)}\nenabled: ${enabled}\nmetadata:\n  ce-ade-origin: user\n---\n\n${text ? `${text}\n` : ""}`;
}

export function newSkillMarkdown(name: string) {
  return skillMarkdown(
    name,
    "Say when the agent should use this skill.",
    `# ${name}\n\nInstructions for the agent. Put longer material in references/, scripts in scripts/, and templates in assets/, and say here when to read them.`,
  );
}

type LegacySkill = { name: string; description: string; body: string; enabled: boolean };

function legacySkills(value: unknown): LegacySkill[] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === "object" && Array.isArray((value as { skills?: unknown }).skills)
      ? (value as { skills: unknown[] }).skills
      : [];
  const skills: LegacySkill[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const text = (key: string) => (typeof record[key] === "string" ? (record[key] as string) : "");
    const skill = { name: text("name").trim(), description: text("description").trim(), body: text("body"), enabled: record.enabled === true };
    if (!skill.name && !skill.description && !skill.body.trim()) continue;
    skills.push(skill);
  }
  return skills;
}

/** Writes skills saved by older versions as folders, once per list. The old entries are left in place. */
async function migrateLegacy(project: string | null, listing: { roots: SkillRoots; skills: SkillEntry[] }) {
  const migrated = { ...readState<Record<string, true>>(MIGRATED_KEY, {}) };
  const lists: [string, SkillScope][] = [[LEGACY_ALWAYS_KEY, "library"]];
  if (project) lists.push([legacyProjectKey(project), "project"]);
  for (const [key, scope] of lists) {
    if (migrated[key]) continue;
    const legacy = legacySkills(readState(key, null));
    const taken = new Set(listing.skills.filter((skill) => skill.scope === scope).map((skill) => skill.folder.split("/")[0]));
    for (const skill of legacy) {
      const folder = uniqueFolder(skillFolderName(skill.name), taken);
      const target = skillFileTarget(listing.roots, project, scope, `${folder}/${SKILL_FILE}`);
      await writeTextFile({
        project: target.base,
        path: target.path,
        text: skillMarkdown(skill.name || folder, skill.description, skill.body, skill.enabled),
        encoding: "utf-8",
        eol: "lf",
        expectedMtimeMs: null,
      });
      taken.add(folder);
    }
    migrated[key] = true;
  }
  writeState(MIGRATED_KEY, migrated);
}

const LINK_PREFIX = "skill-links:";

export function linkedFolders(project: string) {
  const folders = readState<unknown>(LINK_PREFIX + projectKey(project), []);
  return new Set<string>(Array.isArray(folders) ? folders.filter(item => typeof item === "string") : []);
}

// Workspace state resolves project paths to saved IDs, including after a project moves.
export function setProjectSkills(project: string, selection: Skill[], add: boolean) {
  const state = useSkills.getState();
  if (!sameProjectScope(project, state.project)) return;
  const folders = linkedFolders(project);
  const local = new Set(state.skills.filter(skill => skill.scope === "project").map(skill => skill.folder));
  for (const skill of selection) {
    if (!add) folders.delete(skill.folder);
    else if (skill.scope === "library" && skill.hasSkillFile && !local.has(skill.folder)) folders.add(skill.folder);
  }
  writeState(LINK_PREFIX + projectKey(project), [...folders]);
  useSkills.setState({ skills: withState(state.skills, project) });
}

export function retargetSkillLinks(from: string, to?: string) {
  for (const [key, folders] of stateEntries(LINK_PREFIX)) {
    if (!Array.isArray(folders) || !folders.includes(from)) continue;
    writeState(key, folders.flatMap(folder => folder !== from ? [folder] : to ? [to] : []));
  }
}

function withState(entries: SkillEntry[], project: string | null): Skill[] {
  const links = project ? linkedFolders(project) : new Set<string>();
  for (const entry of entries) if (entry.scope === "project") links.delete(entry.folder);
  return entries.map((entry) => {
    const id = skillKey(project, entry.scope, entry.folder);
    const linked = entry.scope === "library" && links.has(entry.folder);
    return { ...entry, id, linked, enabled: entry.scope === "project" || entry.enabled };
  });
}

/** Read the shared library without switching the Host workspace's project. */
export async function chatLibrary() {
  const listing = await listSkills(null);
  return withState([...listing.rootSkills, ...listing.skills].filter(entry => entry.scope === "library"), null);
}

/** True when this skill is listed for the agent with each message. */
export function skillIsSent(skill: Skill) {
  return (skill.scope === "project" || skill.linked || skill.enabled) && skill.hasSkillFile && !skill.error;
}

export function useSentSkillCount() {
  return useSkills((state) => state.skills.filter(skillIsSent).length);
}

/** Change only the top-level flag. Preserve comments, nested metadata and Markdown. */
export function setSkillEnabled(text: string, enabled: boolean) {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const content = text.slice(bom.length);
  const flag = "enabled: " + enabled;
  const start = "---" + newline;
  if (!content.startsWith(start)) return bom + start + flag + newline + start + newline + content;
  const rest = content.slice(start.length);
  const end = rest.search(/^---[ \t]*\r?$/m);
  if (end < 0) throw new Error("Close the SKILL.md front matter with --- first.");
  const header = rest.slice(0, end);
  const key = /^(enabled|"enabled"|'enabled')[ \t]*:/m;
  const field = /^((?:enabled|"enabled"|'enabled')[ \t]*:[ \t]*)(?:true|false|null|~|["'](?:true|false)["'])?([ \t]*(?:#.*)?)$/im;
  const first = header.split(/\r?\n/).find(line => line.trim() && !line.trimStart().startsWith("#"));
  if ((first && /^[ \t{?]/.test(first)) || (key.test(header) && !field.test(header))) {
    throw new Error("Use a top-level enabled: true or enabled: false line in SKILL.md.");
  }
  const updated = key.test(header)
    ? header.replace(field, "$1" + enabled + "$2")
    : flag + newline + header;
  return bom + start + updated + rest.slice(end);
}

type SkillChange = { root: string; path: string; text: string; mtimeMs: number };
const skillListeners = new Set<(change: SkillChange) => void>();

export function onSkillWritten(listener: (change: SkillChange) => void) {
  skillListeners.add(listener);
  return () => skillListeners.delete(listener);
}

let loadToken = 0;

export const useSkills = create<SkillsStore>((set, get) => ({
  ready: false,
  loading: false,
  project: null,
  roots: null,
  skills: [],
  rootSkills: [],
  error: null,
  saving: false,
  setProject: (project) => {
    const next = project ?? null;
    if (get().ready && sameProjectScope(get().project, next)) return;
    set({ ready: true, project: next, skills: [], rootSkills: [], roots: null, error: null, saving: false });
    void (async () => {
      const token = ++loadToken;
      try {
        const listing = await listSkills(next);
        if (token !== loadToken) return;
        await migrateLegacy(next, listing);
      } catch (caught) {
        if (token === loadToken) set({ error: messageOf(caught) });
      }
      if (token === loadToken) await get().refresh();
    })();
  },
  refresh: async () => {
    const project = get().project;
    const token = ++loadToken;
    set({ loading: true });
    try {
      const listing = await listSkills(project);
      if (token !== loadToken || !sameProjectScope(project, get().project)) return;
      set({
        loading: false,
        roots: listing.roots,
        skills: withState(listing.skills, project),
        rootSkills: withState(listing.rootSkills ?? [], project),
        error: null,
      });
    } catch (caught) {
      if (token === loadToken) set({ loading: false, error: messageOf(caught) });
    }
  },
  setEnabled: async (selection, enabled) => {
    const { project, roots, saving, skills } = get();
    if (!roots || saving) return;
    const selected = Array.isArray(selection) ? selection : [selection];
    const available = new Set(skills);
    const failures: string[] = [];
    set({ saving: true, error: null });
    try {
      for (const skill of selected) {
        if (skill.scope !== "library" || !available.has(skill) || !skill.hasSkillFile || skill.error || skill.enabled === enabled) continue;
        const { base, path } = skillFileTarget(roots, project, skill.scope, skill.folder + "/" + SKILL_FILE);
        try {
          const file = await readTextFile(base, path);
          if (file.binary || file.tooLarge) throw new Error("Cannot edit this SKILL.md.");
          const text = setSkillEnabled(file.text, enabled);
          const result = await writeTextFile({
            project: base, path, text, encoding: file.encoding, eol: file.eol, expectedMtimeMs: file.mtimeMs,
          });
          if (result.conflict) throw new Error("SKILL.md changed. Reload and try again.");
          for (const notify of skillListeners) notify({ root: base, path, text, mtimeMs: result.mtimeMs });
        } catch (error) {
          failures.push(skill.folder + ": " + messageOf(error));
        }
      }
      if (sameProjectScope(project, get().project) || selected.some(item => item.scope === "library")) {
        await get().refresh();
      }
    } finally {
      if (sameProjectScope(project, get().project)) {
        set({ saving: false, error: failures[0] ?? get().error });
      }
    }
  },
}));

/** Creates `<root>/<folder>/SKILL.md` from a template. Returns the folder name. */
export async function createSkill(scope: SkillScope, name: string) {
  const { roots, project, skills } = useSkills.getState();
  if (!roots) throw new Error("Skills are still loading.");
  const taken = new Set(skills.filter((skill) => skill.scope === scope).map((skill) => skill.folder.split("/")[0]));
  const folder = uniqueFolder(skillFolderName(name), taken);
  const target = skillFileTarget(roots, project, scope, `${folder}/${SKILL_FILE}`);
  await writeTextFile({ project: target.base, path: target.path, text: newSkillMarkdown(name.trim() || folder), encoding: "utf-8", eol: "lf", expectedMtimeMs: null });
  await useSkills.getState().refresh();
  return folder;
}

/** Skills the agent can be told about with each message. */
export function skillsForPrompt() {
  return useSkills.getState().skills.filter(skillIsSent);
}

/** Explicit mentions and slash commands can use any readable skill. */
export function skillsCatalog() {
  return useSkills.getState().skills.filter((skill) => skill.hasSkillFile && !skill.error);
}

/** Closes each group so the transcript can hide skill text that has blank lines. Matches `SKILL_GROUP_END` in agents.rs. */
const GROUP_END = "<!-- end of skills -->";
const CATALOG_LEAD =
  "Skills from the user. Each one is a folder with a SKILL.md. When a skill's description fits the task, read its SKILL.md first, then read other files in that folder only as needed.";
const INVOKED_LEAD = "The user invoked these skills for this message. Follow them. Read other files in a skill's folder when its instructions point to them.";

function skillFilePath(skill: Skill) {
  return `${skill.path.replace(/[\\/]+$/, "")}${skill.path.includes("\\") ? "\\" : "/"}${SKILL_FILE}`;
}

// The store replaces skills on refresh. Weak keys let old projects fall out
// of the cache, and membership is still selected independently for each turn.
const catalogBlocks = new WeakMap<Skill, string>();

/** Name, description, and SKILL.md path for each skill. The agent reads the files it needs. */
export function skillsCatalogPrompt(skills: Skill[]) {
  if (skills.length === 0) return "";
  const blocks = skills.map((skill) => {
    const cached = catalogBlocks.get(skill);
    if (cached) return cached;
    const block = [`### ${skill.name.trim() || skill.folder}`, skill.description.trim() || "No description.", `SKILL.md: ${skillFilePath(skill)}`].join("\n");
    catalogBlocks.set(skill, block);
    return block;
  });
  return `${CATALOG_LEAD}\n\n${blocks.join("\n\n")}\n\n${GROUP_END}`;
}

/** The full SKILL.md of each skill named with `/name`. A skill that cannot be read is listed by path instead. */
export async function invokedSkillsPrompt(project: string | null, skills: Skill[]) {
  if (skills.length === 0) return "";
  const blocks = await Promise.all(
    skills.map(async (skill) => {
      const title = `### ${skill.name.trim() || skill.folder}`;
      try {
        const read = await readSkillBody(project, skill.scope, skill.folder);
        const body = read.body.length > BODY_LIMIT ? `${read.body.slice(0, BODY_LIMIT)}\n\n(SKILL.md is longer. Read the rest at ${skillFilePath(skill)}.)` : read.body;
        return [title, `Folder: ${read.path}`, read.description, body].filter(Boolean).join("\n");
      } catch {
        return [title, `Read ${skillFilePath(skill)} and follow it.`].join("\n");
      }
    }),
  );
  return `${INVOKED_LEAD}\n\n${blocks.join("\n\n")}\n\n${GROUP_END}`;
}
