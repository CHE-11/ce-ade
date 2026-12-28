import type { LegacyKnowledgeTabSizes } from "../../../types/git";
import { listDirectory, standaloneDocument } from "./git-client";
import { isImagePath, joinPath, relativeTo } from "./paths";
import { createFile, createFolder, deleteProjectPath, importPaths, indexedFiles, readTextFile, renameProjectPath, statPath, writeTextFile } from "./workbench-client";
import { saveAgentMedia } from "./agent-client";
import { buildNote, linkNotes, noteCatalog, replaceNotes, type VaultNote } from "./knowledge-index";
import { rewriteWikiTargets, noteRenameTargets, rewriteTag, uniqueNotePath } from "./knowledge-refactor";
import {
  DEFAULT_VAULT_SETTINGS,
  DEFAULT_VAULT_WORKSPACE,
  parseJsonFile,
  parseVaultSettings,
  parseVaultWorkspace,
  serializeVaultFile,
  VAULT_DIR,
  VAULT_RULES_DIR,
  VAULT_SETTINGS,
  VAULT_SKILLS_DIR,
  VAULT_WORKSPACE,
  type VaultSettings,
  type VaultWorkspace,
} from "./knowledge-vault";
import { isHiddenVaultPath, isVaultNote, safeNoteFileName, slashPath } from "./knowledge-wiki";
import { rewriteLayoutPaths } from "./knowledge-layout";

async function ensureFolder(root: string, path: string) {
  const stat = await statPath(root, path);
  if (stat.exists) {
    if (!stat.folder) throw new Error(path + " exists and is not a folder.");
    return;
  }
  await createFolder(root, path);
}

async function readOptional(root: string, path: string) {
  const stat = await statPath(root, path);
  if (!stat.exists || stat.folder) return null;
  return readTextFile(root, path);
}

async function writeVaultFile(root: string, path: string, text: string, mtimeMs: number | null) {
  const stat = await statPath(root, path);
  if (!stat.exists) await createFile(root, path);
  const current = stat.exists ? await readTextFile(root, path) : null;
  const result = await writeTextFile({
    project: root,
    path,
    text,
    encoding: "utf-8",
    eol: "lf",
    expectedMtimeMs: current?.mtimeMs ?? mtimeMs,
  });
  if (result.conflict) throw new Error(path + " changed on disk.");
  return result;
}

export async function ensureVault(root: string, legacyTabs?: LegacyKnowledgeTabSizes) {
  await ensureFolder(root, VAULT_DIR);
  await ensureFolder(root, VAULT_DIR + "/components");
  const settingsFile = await readOptional(root, VAULT_SETTINGS);
  const workspaceFile = await readOptional(root, VAULT_WORKSPACE);
  const settings = settingsFile ? parseVaultSettings(parseJsonFile(settingsFile.text), legacyTabs) : DEFAULT_VAULT_SETTINGS;
  const workspace = workspaceFile ? parseVaultWorkspace(parseJsonFile(workspaceFile.text)) : DEFAULT_VAULT_WORKSPACE;
  if (!settingsFile) await writeVaultFile(root, VAULT_SETTINGS, serializeVaultFile(settings), null);
  if (!workspaceFile) await writeVaultFile(root, VAULT_WORKSPACE, serializeVaultFile(workspaceForDisk(root, workspace)), null);
  await ensureKnowledgeAgentFiles(root);
  return {
    settings,
    workspace: workspaceFromDisk(root, workspace),
    settingsMtime: (await statPath(root, VAULT_SETTINGS)).mtimeMs,
    workspaceMtime: (await statPath(root, VAULT_WORKSPACE)).mtimeMs,
  };
}

const DEFAULT_VAULT_RULES = `---
description: Knowledge vault rules for writing, reading, and learning.
alwaysApply: true
---

# Knowledge rules

This chat writes, reads, and studies notes in the knowledge vault.

- Keep Markdown structure, wiki links, tags, and frontmatter unless the user asks to change them.
- Read a note before editing it. Prefer a small, clear edit.
- Treat the vault as notes and sources. Do not run builds, installs, or coding refactors unless the user asks.
- Skills live in \`.ce-ade-vault/skills\`. Rules live in \`.ce-ade-vault/rules\`.
`;

const DEFAULT_WRITING_SKILL = `---
name: writing
description: Draft, revise, summarize, and study notes in the knowledge vault.
---

# Writing

Use this skill when the user wants to draft, revise, summarize, or study notes.

- Match the note's voice and structure.
- Keep headings, lists, and wiki links readable.
- When the user is learning, explain from the notes and name the note paths you used.
`;

async function ensureKnowledgeAgentFiles(root: string) {
  const rules = await statPath(root, VAULT_RULES_DIR);
  if (!rules.exists) {
    await ensureFolder(root, VAULT_RULES_DIR);
    await writeVaultFile(root, VAULT_RULES_DIR + "/rules.mdc", DEFAULT_VAULT_RULES, null);
  }
  const skills = await statPath(root, VAULT_SKILLS_DIR);
  if (!skills.exists) {
    await ensureFolder(root, VAULT_SKILLS_DIR + "/writing");
    await writeVaultFile(root, VAULT_SKILLS_DIR + "/writing/SKILL.md", DEFAULT_WRITING_SKILL, null);
  }
}

export async function saveVaultSettings(root: string, settings: VaultSettings, mtimeMs: number | null) {
  await ensureFolder(root, VAULT_DIR);
  return writeVaultFile(root, VAULT_SETTINGS, serializeVaultFile(settings), mtimeMs);
}

export async function saveVaultWorkspace(root: string, workspace: VaultWorkspace, mtimeMs: number | null) {
  await ensureFolder(root, VAULT_DIR);
  return writeVaultFile(root, VAULT_WORKSPACE, serializeVaultFile(workspaceForDisk(root, workspace)), mtimeMs);
}

function workspaceForDisk(root: string, workspace: VaultWorkspace): VaultWorkspace {
  return {
    ...workspace,
    layout: rewriteLayoutPaths(workspace.layout, path => relativeTo(root, path) ?? slashPath(path)),
  };
}

function workspaceFromDisk(root: string, workspace: VaultWorkspace): VaultWorkspace {
  return {
    ...workspace,
    layout: rewriteLayoutPaths(workspace.layout, path => path ? joinPath(root, slashPath(path)) : null),
  };
}

async function walkNotes(root: string, folder = ""): Promise<string[]> {
  const entries = await listDirectory(root, folder);
  const found: string[] = [];
  for (const entry of entries) {
    const relative = slashPath(entry.relativePath || (folder ? folder + "/" + entry.name : entry.name));
    if (isHiddenVaultPath(relative)) continue;
    if (entry.kind === "folder") found.push(...await walkNotes(root, relative));
    else if (isVaultNote(relative)) found.push(relative);
  }
  return found;
}

export async function listVaultNotes(root: string) {
  try {
    const indexed = noteCatalog(await indexedFiles(root));
    if (indexed.length) return indexed;
  } catch {
    // Fall back to a directory walk when the index is not ready.
  }
  return walkNotes(root);
}

async function mapPool<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>) {
  const result: R[] = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      result[index] = await work(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return result;
}

function under(path: string, folders: readonly string[]) {
  return folders.map(folder => slashPath(folder).replace(/^\/+|\/+$/g, "")).some(folder => folder && (path === folder || path.startsWith(folder + "/")));
}

async function readNote(root: string, path: string) {
  const absolute = joinPath(root, path);
  const { file } = await standaloneDocument(absolute);
  return file.binary || file.tooLarge ? null : buildNote(path, absolute, file.text, file.mtimeMs);
}

/** Reloads only the changed paths. Null when a folder changed, which needs `loadVaultIndex`. */
export async function reloadVaultNotes(root: string, notes: readonly VaultNote[], changed: readonly string[], hideFolders: readonly string[] = []) {
  const paths = [...new Set(changed.map(slashPath))].filter(path => path && !isHiddenVaultPath(path) && !under(path, hideFolders));
  const stats = await mapPool(paths, 8, path => statPath(root, path).catch(() => null));
  if (stats.some(stat => stat?.exists && stat.folder)) return null;
  const present = paths.filter((path, index) => stats[index]?.exists && isVaultNote(path));
  const gone = paths.filter((_path, index) => !stats[index]?.exists);
  const loaded = (await mapPool(present, 8, path => readNote(root, path).catch(() => null))).filter((note): note is VaultNote => Boolean(note));
  // Attachments and settings files change too. The notes stay as they were.
  if (!loaded.length && !notes.some(note => under(note.path, gone))) return notes;
  return replaceNotes(notes, loaded, path => under(path, gone));
}

export async function loadVaultIndex(root: string, drafts: Record<string, string> = {}, previous: readonly VaultNote[] = [], hideFolders: readonly string[] = []) {
  const paths = (await listVaultNotes(root)).filter(path => !under(path, hideFolders));
  const prior = new Map(previous.map(note => [note.path, note]));
  const notes = await mapPool(paths, 8, async path => {
    const absolute = joinPath(root, path);
    try {
      const draft = drafts[absolute] ?? drafts[path];
      if (draft != null) return buildNote(path, absolute, draft, Date.now());
      const cached = prior.get(path);
      if (cached) {
        const stat = await statPath(root, path);
        if (stat.exists && !stat.folder && stat.mtimeMs === cached.mtimeMs) return { ...cached, resolved: [], inlinks: [] };
      }
      return await readNote(root, path);
    } catch {
      return null;
    }
  });
  return linkNotes(notes.filter((note): note is VaultNote => Boolean(note)));
}

export async function createVaultNote(root: string, name: string, folder = "", body?: string) {
  const file = safeNoteFileName(name);
  const relative = slashPath(folder ? folder.replace(/\/+$/, "") + "/" + file : file);
  const absolute = joinPath(root, relative);
  const stat = await statPath(root, relative);
  if (!stat.exists) await writeNoteText(root, relative, body ?? "# " + file.replace(/\.md$/i, "") + "\n\n");
  return absolute;
}

/** Always writes a new file. When the name is taken it adds a number, so `body` is never dropped. */
export async function createUniqueVaultNote(root: string, name: string, folder: string, body: string) {
  const relative = await uniqueNotePath(name, folder, async path => (await statPath(root, path)).exists);
  await createFile(root, relative);
  await writeNoteText(root, relative, body);
  return { relative, absolute: joinPath(root, relative) };
}

async function writeNoteText(root: string, relative: string, text: string) {
  const stat = await statPath(root, relative);
  if (!stat.exists) await createFile(root, relative);
  const current = stat.exists ? await readTextFile(root, relative) : null;
  if (current?.binary || current?.tooLarge) throw new Error(relative + " cannot be edited as text.");
  const result = await writeTextFile({
    project: root,
    path: relative,
    text,
    encoding: current?.encoding ?? "utf-8",
    eol: current?.eol ?? "lf",
    expectedMtimeMs: current?.mtimeMs ?? null,
  });
  if (result.conflict) throw new Error(relative + " changed on disk. Nothing was written.");
}

export async function writeVaultNote(root: string, relative: string, text: string) {
  await writeNoteText(root, relative, text);
}

export async function listVaultFolder(root: string, folder: string) {
  try {
    return await listDirectory(root, folder);
  } catch {
    return [];
  }
}

export async function saveAttachmentFile(root: string, folder: string, file: File) {
  if (/[#\[\]|]/.test(folder) || folder.split("/").includes("..")) {
    throw new Error("Choose a folder inside this vault without #, brackets or | in Knowledge settings.");
  }
  await ensureFolder(root, folder);
  const diskPath = (file as File & { path?: string }).path?.trim();
  const name = file.name || "attachment";
  const image = isImagePath(name) || file.type.startsWith("image/");
  if (diskPath) {
    const destination = image ? crypto.randomUUID() + "-" + name.replace(/[#\[\]|]/g, "_") : name;
    const copied = await importPaths(root, folder, [diskPath], destination);
    return slashPath(copied[0] ?? folder + "/" + destination);
  }
  if (!image && (/^(text\/|application\/(json|xml|javascript))/.test(file.type) || /\.(md|txt|csv|json)$/i.test(name))) {
    const relative = slashPath(folder.replace(/\/+$/, "") + "/" + name);
    await writeNoteText(root, relative, await file.text());
    return relative;
  }
  const buffer = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of buffer) binary += String.fromCharCode(byte);
  const saved = await saveAgentMedia(name, file.type || "application/octet-stream", btoa(binary));
  // The native media name includes a timestamp and sequence, even for consecutive image.png pastes.
  const destination = image ? saved.name : name;
  const copied = await importPaths(root, folder, [saved.path], destination);
  return slashPath(copied[0] ?? folder + "/" + destination);
}

export async function listTemplates(root: string, folder: string) {
  const entries = await listVaultFolder(root, folder);
  const found: { name: string; path: string }[] = [];
  for (const entry of entries) {
    const relative = slashPath(entry.relativePath || folder.replace(/\/+$/, "") + "/" + entry.name);
    if (entry.kind === "folder") found.push(...await listTemplates(root, relative));
    else if (isVaultNote(relative)) found.push({ name: entry.name.replace(/\.(md|markdown|mdx)$/i, ""), path: relative });
  }
  return found;
}

export type NoteSnapshot = { path: string; stamp: number };

async function snapshotsIn(root: string, folder: string): Promise<NoteSnapshot[]> {
  if (!(await statPath(root, folder)).exists) return [];
  const entries = await listDirectory(root, folder);
  return entries.flatMap(entry => {
    const match = /^(\d{1,15})\.md$/.exec(entry.name);
    return entry.kind === "file" && match ? [{ path: folder + "/" + entry.name, stamp: Number(match[1]) }] : [];
  });
}

export async function listNoteSnapshots(root: string, relative: string) {
  const path = slashPath(relative);
  // Older vaults flattened separators to "__". Keep those versions available.
  const legacy = path.replaceAll("/", "__");
  const [current, older] = await Promise.all([
    snapshotsIn(root, VAULT_DIR + "/recovery/" + path),
    snapshotsIn(root, VAULT_DIR + "/history/" + legacy),
  ]);
  return [...current, ...older].sort((left, right) => right.stamp - left.stamp);
}

async function snapshotNote(root: string, relative: string, previous: string) {
  const snapshots = await listNoteSnapshots(root, relative);
  const stamp = Math.max(Date.now(), (snapshots[0]?.stamp ?? 0) + 1);
  // The native writer atomically creates the file and missing parent directories.
  const result = await writeTextFile({
    project: root, path: VAULT_DIR + "/recovery/" + slashPath(relative) + "/" + stamp + ".md",
    text: previous, encoding: "utf-8", eol: "lf", expectedMtimeMs: null,
  });
  if (result.conflict) throw new Error("Snapshot changed on disk.");
  return snapshots;
}

export async function saveWithRecovery<T>(
  root: string, relative: string, previous: string,
  { limit, restoring, warn }: { limit: number; restoring: boolean; warn: (message: string) => void },
  save: () => Promise<T>,
) {
  let snapshots: NoteSnapshot[];
  try {
    snapshots = await snapshotNote(root, relative, previous);
  } catch (error) {
    const message = "Could not create a recovery snapshot for " + relative + ". " + String(error);
    // Never replace the current note without the backup promised at confirmation.
    if (restoring) throw new Error(message);
    warn(message);
    return save();
  }
  const saved = await save();
  // A failed or conflicting note save must never evict the version being restored.
  try {
    for (const extra of snapshots.slice(Math.max(0, limit - 1))) await deleteProjectPath(root, extra.path);
  } catch (error) {
    warn("Note saved. Could not remove old recovery snapshots. " + String(error));
  }
  return saved;
}

export async function readVaultText(root: string, relative: string) {
  const file = await readTextFile(root, relative);
  if (file.binary || file.tooLarge) throw new Error(relative + " cannot be read as text.");
  return file.text;
}

export async function moveNoteToTrash(root: string, relative: string, trashFolder: string) {
  await ensureFolder(root, trashFolder);
  const name = slashPath(relative).replaceAll("/", "__");
  const dest = trashFolder.replace(/\/+$/, "") + "/" + Date.now() + "__" + name;
  await renameProjectPath(root, relative, dest, [], false);
  return dest;
}

export async function listTrash(root: string, trashFolder: string) {
  const entries = await listVaultFolder(root, trashFolder);
  return entries.filter(entry => entry.kind !== "folder").map(entry => ({
    name: entry.name,
    path: trashFolder.replace(/\/+$/, "") + "/" + entry.name,
  }));
}

export async function restoreTrashNote(root: string, trashPath: string) {
  const name = slashPath(trashPath).split("/").pop() ?? trashPath;
  const original = name.replace(/^\d+__/, "").replaceAll("__", "/");
  await ensureFolder(root, original.split("/").slice(0, -1).join("/"));
  await renameProjectPath(root, trashPath, original, [], false);
  return original;
}

export async function rewriteVaultLinks(root: string, notes: readonly VaultNote[], fromPath: string, toPath: string) {
  const rename = noteRenameTargets(fromPath, toPath);
  for (const note of notes) {
    const next = rewriteWikiTargets(note.text, rename);
    if (next !== note.text) await writeNoteText(root, note.path, next);
  }
}

export async function rewriteVaultTag(root: string, notes: readonly VaultNote[], from: string, to: string) {
  for (const note of notes) {
    const next = rewriteTag(note.text, from, to);
    if (next !== note.text) await writeNoteText(root, note.path, next);
  }
}

export type SavedQuery = { id: string; name: string; query: string };

export async function loadSavedQueries(root: string): Promise<SavedQuery[]> {
  const file = await readOptional(root, VAULT_DIR + "/queries.json");
  const parsed = file ? parseJsonFile(file.text) : null;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is SavedQuery => Boolean(item && typeof item === "object" && typeof (item as SavedQuery).id === "string" && typeof (item as SavedQuery).query === "string")).map(item => ({
    id: item.id,
    name: typeof item.name === "string" ? item.name : item.id,
    query: item.query,
  }));
}

export async function saveSavedQueries(root: string, queries: SavedQuery[]) {
  await ensureFolder(root, VAULT_DIR);
  const path = VAULT_DIR + "/queries.json";
  const current = await readOptional(root, path);
  if (!current) await createFile(root, path);
  await writeVaultFile(root, path, serializeVaultFile(queries), current?.mtimeMs ?? null);
}
