import {
  ArrowRightLeft,
  Check,
  ChevronRight,
  Columns2,
  Copy,
  ExternalLink,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  SquareSlash,
  Store,
  TextCursorInput,
  ToggleLeft,
  ToggleRight,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { DirEntry } from "../../../../../types/git";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { SkillMarketDialog } from "./SkillMarketDialog";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { attachToAgent } from "../../../lib/agent-context";
import { slashCommands } from "../../../lib/agent-slash";
import { cn } from "../../../lib/cn";
import { listDirectory, revealInExplorer } from "../../../lib/git-client";
import { disposeDocument, renameDocument } from "../../../lib/monaco/documents";
import { dirName, fileName, joinPath } from "../../../lib/paths";
import { useEditor } from "../../../lib/stores/editor";
import { usePlugins } from "@/lib/stores/plugins";
import {
  createSkill,
  createSkillFolder,
  newSkillMarkdown,
  PROJECT_SKILLS_DIR,
  SKILL_FILE,
  skillFileTarget,
  skillIsSent,
  skillKey,
  skillsCatalog,
  useSkills,
  type Skill,
  type SkillScope,
} from "../../../lib/stores/skills";
import { messageOf } from "../../../lib/tree";
import { createFile, deleteProjectPath, moveSkill, renameProjectPath, writeTextFile } from "../../../lib/workbench-client";

/** Paths below are relative to a skills root: `<skill folder>/<file or folder>`. */
type Draft =
  | { mode: "skill"; scope: SkillScope; value: string }
  | { mode: "file" | "folder"; scope: SkillScope; parent: string; value: string }
  | { mode: "rename"; scope: SkillScope; target: string; value: string };

type Pending = { scope: SkillScope; path: string; folder: boolean };
/** `dir` is "" for the list itself. */
type DropTarget = { scope: SkillScope; dir: string };
type Drag = { scope: SkillScope; path: string; folder: boolean; target: DropTarget | null };
type MenuTarget = { kind: "section"; scope: SkillScope } | { kind: "skill"; id: string } | { kind: "entry"; scope: SkillScope; path: string; folder: boolean };
type Menu = MenuTarget & { x: number; y: number };

const DRAG_THRESHOLD = 4;
const SCOPE_TITLE: Record<SkillScope, string> = { project: "This project", always: "Every project" };
const actionClass = "flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200";
const NAME_INVALID = /[<>:"|?*\\/\u0000-\u001f]/;

function dirKey(scope: SkillScope, dir: string) {
  return `${scope}:${dir}`;
}

function joinRel(parent: string, name: string) {
  return parent ? `${parent}/${name}` : name;
}

function inside(path: string, parent: string) {
  return path === parent || path.startsWith(`${parent}/`);
}

function isTopLevel(path: string) {
  return !path.includes("/");
}

/** A whole skill can move to the other list; anything else moves into a folder of the same list. */
function dropFor(drag: Drag, target: DropTarget | null): DropTarget | null {
  if (!target) return null;
  if (drag.scope !== target.scope) return isTopLevel(drag.path) ? { scope: target.scope, dir: "" } : null;
  if (target.dir === "" || target.dir === dirName(drag.path)) return null;
  if (drag.folder && inside(target.dir, drag.path)) return null;
  return target;
}

function targetAt(x: number, y: number): DropTarget | null {
  const element = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-skill-drop-scope]");
  const scope = element?.dataset.skillDropScope;
  if (!element || (scope !== "project" && scope !== "always")) return null;
  return { scope, dir: element.dataset.skillDropDir ?? "" };
}

function nameError(value: string) {
  if (!value) return "Enter a name.";
  if (NAME_INVALID.test(value)) return "Names cannot contain < > : \" | ? * / \\ or control characters.";
  if (value === "." || value === ".." || /[ .]$/.test(value)) return "Names cannot end with a space or a period.";
  return null;
}

export function SkillsPanel({ project, instance }: { project: string | null; instance?: string }) {
  const sid = useCallback((id: string) => (instance ? `${instance}-${id}` : id), [instance]);
  const ready = useSkills((state) => state.ready);
  const roots = useSkills((state) => state.roots);
  const skills = useSkills((state) => state.skills);
  const pluginItems = usePlugins(state=>state.items);
  const loadError = useSkills((state) => state.error);
  const loading = useSkills((state) => state.loading);
  const revision = useSkills((state) => state.revision);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [focusedSkill, setFocusedSkill] = useState<string | null>(null);
  const [children, setChildren] = useState<Record<string, DirEntry[]>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [market, setMarket] = useState(false);
  const closeMenu = useCallback(() => setMenu(null), []);
  const expandedRef = useRef(expanded);
  const draftRef = useRef(draft);
  const suppressClick = useRef(false);
  const endDrag = useRef<(() => void) | null>(null);
  expandedRef.current = expanded;
  draftRef.current = draft;

  useEffect(() => {
    useSkills.getState().setProject(project);
  }, [project, ready]);

  useEffect(() => {
    setExpanded(new Set());
    setFocusedSkill(null);
    setChildren({});
    setDraft(null);
    setMenu(null);
  }, [project]);

  useEffect(() => {
    const onFocus = () => void useSkills.getState().refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      endDrag.current?.();
    };
  }, []);

  const locate = useCallback(
    (scope: SkillScope, relative: string) => {
      if (!roots) throw new Error("Skills are still loading.");
      return skillFileTarget(roots, project, scope, relative);
    },
    [roots, project],
  );

  const loadDir = useCallback(
    async (scope: SkillScope, dir: string) => {
      const key = dirKey(scope, dir);
      try {
        const target = locate(scope, dir);
        const entries = await listDirectory(target.base, target.path);
        setChildren((current) => ({ ...current, [key]: entries.map((entry) => ({ ...entry, relativePath: joinRel(dir, entry.name) })) }));
      } catch {
        setChildren((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
    },
    [locate],
  );

  useEffect(() => {
    if (!roots) return;
    for (const key of expandedRef.current) {
      const split = key.indexOf(":");
      void loadDir(key.slice(0, split) as SkillScope, key.slice(split + 1));
    }
  }, [revision, roots, loadDir]);

  const refresh = () => useSkills.getState().refresh();

  const expand = (scope: SkillScope, dir: string) => {
    const key = dirKey(scope, dir);
    if (!expandedRef.current.has(key)) setExpanded((current) => new Set(current).add(key));
    void loadDir(scope, dir);
  };

  const toggle = (scope: SkillScope, dir: string) => {
    if (suppressClick.current) return;
    const key = dirKey(scope, dir);
    if (expandedRef.current.has(key)) {
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
      return;
    }
    expand(scope, dir);
  };

  const selectSkill = (skill: Skill) => {
    if (suppressClick.current) return;
    const key = dirKey(skill.scope, skill.folder);
    if (focusedSkill === key && expandedRef.current.has(key)) {
      toggle(skill.scope, skill.folder);
      return;
    }
    setFocusedSkill(key);
    if (!expandedRef.current.has(key)) expand(skill.scope, skill.folder);
  };

  const openFile = (scope: SkillScope, relative: string, preview: boolean) => {
    if (suppressClick.current || !roots) return;
    if (scope === "project") useEditor.getState().openFile(`${PROJECT_SKILLS_DIR}/${relative}`, { preview });
    else useEditor.getState().openSkillFile(roots.always, relative);
  };

  const retargetTabs = (scope: SkillScope, from: string, to: string) => {
    if (!roots) return;
    if (scope === "always") {
      useEditor.getState().renameSkillFiles(roots.always, from, to);
      return;
    }
    if (!project) return;
    const fromPath = `${PROJECT_SKILLS_DIR}/${from}`;
    const toPath = `${PROJECT_SKILLS_DIR}/${to}`;
    useEditor.getState().renamePath(fromPath, toPath);
    renameDocument(project, fromPath, toPath);
  };

  const closeTabs = (scope: SkillScope, path: string) => {
    if (!roots) return;
    if (scope === "always") {
      useEditor.getState().closeSkillFiles(roots.always, path);
      return;
    }
    if (!project) return;
    const full = `${PROJECT_SKILLS_DIR}/${path}`;
    const state = useEditor.getState();
    const ids = Object.values(state.tabs)
      .filter((tab) => tab.kind === "file" && inside(tab.path, full))
      .map((tab) => tab.id);
    if (ids.length > 0) state.closeTabs(ids);
    for (const doc of Object.keys(state.docs)) {
      if (inside(doc, full)) disposeDocument(project, doc);
    }
  };

  const forget = (scope: SkillScope, path: string, destination?: DropTarget) => {
    const key = dirKey(scope, path);
    setExpanded((current) => new Set([...current].filter((entry) => !inside(entry, key))));
    setFocusedSkill((current) => current === key ? (destination ? dirKey(destination.scope, destination.dir) : null) : current);
    if (destination && expandedRef.current.has(key)) expand(destination.scope, destination.dir);
  };

  const run = async (work: () => Promise<void>) => {
    try {
      await work();
      setNotice(null);
    } catch (caught) {
      setNotice(messageOf(caught));
    }
  };

  const submit = async () => {
    const current = draftRef.current;
    if (!current) return;
    draftRef.current = null;
    setDraft(null);
    const value = current.value.trim();
    if (!value) return;
    if (current.mode !== "skill") {
      const problem = nameError(value);
      if (problem) {
        setNotice(problem);
        return;
      }
    }
    await run(async () => {
      if (current.mode === "skill") {
        const folder = await createSkill(current.scope, value);
        setFocusedSkill(dirKey(current.scope, folder));
        expand(current.scope, folder);
        openFile(current.scope, `${folder}/${SKILL_FILE}`, false);
        return;
      }
      if (current.mode === "file" || current.mode === "folder") {
        const relative = joinRel(current.parent, value);
        if (current.mode === "file") {
          const target = locate(current.scope, relative);
          await createFile(target.base, target.path);
        } else {
          await createSkillFolder(current.scope, relative);
        }
        expand(current.scope, current.parent);
        await refresh();
        if (current.mode === "file") openFile(current.scope, relative, false);
        return;
      }
      if (current.mode !== "rename") return;
      const to = joinRel(dirName(current.target), value);
      if (to === current.target) return;
      const from = locate(current.scope, current.target);
      await renameProjectPath(from.base, from.path, locate(current.scope, to).path);
      retargetTabs(current.scope, current.target, to);
      forget(current.scope, current.target, isTopLevel(current.target) ? { scope: current.scope, dir: to } : undefined);
      if (isTopLevel(current.target)) useSkills.getState().carryDisabled(skillKey(project, current.scope, current.target), skillKey(project, current.scope, to));
      await refresh();
    });
  };

  const editSkill = async (skill: Skill) => {
    const relative = `${skill.folder}/${SKILL_FILE}`;
    if (!skill.hasSkillFile) {
      await run(async () => {
        const target = locate(skill.scope, relative);
        await writeTextFile({ project: target.base, path: target.path, text: newSkillMarkdown(skill.folder), encoding: "utf-8", eol: "lf", expectedMtimeMs: null });
        await refresh();
      });
    }
    openFile(skill.scope, relative, false);
  };

  const confirmDelete = async () => {
    const current = pending;
    setPending(null);
    if (!current) return;
    await run(async () => {
      closeTabs(current.scope, current.path);
      const target = locate(current.scope, current.path);
      await deleteProjectPath(target.base, target.path);
      forget(current.scope, current.path);
      await refresh();
    });
  };

  const drop = async (moving: Drag, target: DropTarget) => {
    await run(async () => {
      if (moving.scope !== target.scope) {
        closeTabs(moving.scope, moving.path);
        await moveSkill(project, moving.scope, moving.path, target.scope);
        useSkills.getState().carryDisabled(skillKey(project, moving.scope, moving.path), skillKey(project, target.scope, moving.path));
        forget(moving.scope, moving.path, { scope: target.scope, dir: moving.path });
      } else {
        const to = joinRel(target.dir, fileName(moving.path));
        const from = locate(moving.scope, moving.path);
        await renameProjectPath(from.base, from.path, locate(moving.scope, to).path);
        retargetTabs(moving.scope, moving.path, to);
        forget(moving.scope, moving.path);
        expand(moving.scope, target.dir);
      }
      await refresh();
    });
  };

  const startDrag = (event: ReactPointerEvent<HTMLElement>, scope: SkillScope, path: string, folder: boolean) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button:not([data-skill-disclosure]), input")) return;
    endDrag.current?.();
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let current: Drag = { scope, path, folder, target: null };

    const onMove = (move: PointerEvent) => {
      if (!started) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < DRAG_THRESHOLD) return;
        started = true;
      }
      current = { ...current, target: dropFor(current, targetAt(move.clientX, move.clientY)) };
      setDrag(current);
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      endDrag.current = null;
      if (!started) return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      setDrag(null);
      if (commit && current.target) void drop(current, current.target);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (key: KeyboardEvent) => {
      if (key.key === "Escape") finish(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    endDrag.current = () => finish(false);
  };

  const isDropTarget = (scope: SkillScope, dir: string) => drag?.target?.scope === scope && drag.target.dir === dir;

  const openMenu = (event: ReactMouseEvent<HTMLElement>, target: MenuTarget) => {
    if ((event.target as HTMLElement).closest("input")) return;
    event.preventDefault();
    event.stopPropagation();
    endDrag.current?.();
    setMenu({ ...target, x: event.clientX, y: event.clientY });
  };

  const menuOn = (target: MenuTarget) => {
    if (!menu || menu.kind !== target.kind) return false;
    if (menu.kind === "skill" && target.kind === "skill") return menu.id === target.id;
    if (menu.kind === "entry" && target.kind === "entry") return menu.scope === target.scope && menu.path === target.path;
    return menu.kind === "section" && target.kind === "section" && menu.scope === target.scope;
  };

  const pick = (work: () => void) => () => {
    setMenu(null);
    work();
  };

  const rootOf = (scope: SkillScope) => (scope === "always" ? roots?.always : roots?.project) ?? null;

  const fullPath = (scope: SkillScope, relative: string) => {
    const root = rootOf(scope);
    return root ? joinPath(root, relative) : null;
  };

  const copyText = (text: string) => void run(() => navigator.clipboard.writeText(text));

  const reveal = (path: string) => void run(() => revealInExplorer(path));

  const projectFile = (relative: string) => `${PROJECT_SKILLS_DIR}/${relative}`;

  const openToSide = (relative: string) => {
    const path = projectFile(relative);
    const state = useEditor.getState();
    if (state.groups.length < 2) {
      state.openFile(path);
      state.splitRight();
      return;
    }
    const other = state.groups.find((group) => group.id !== state.activeGroup);
    state.openFile(path, { group: other?.id });
  };

  const addToAgent = (relative: string) => attachToAgent({ path: projectFile(relative), startLine: null, endLine: null, text: null, language: "" });

  const startNew = (mode: "file" | "folder", scope: SkillScope, parent: string) => {
    expand(scope, parent);
    setDraft({ mode, scope, parent, value: "" });
  };

  const moveTo = (skill: Skill, scope: SkillScope) => void drop({ scope: skill.scope, path: skill.folder, folder: true, target: null }, { scope, dir: "" });

  const renderMenu = () => {
    if (!menu) return null;
    const common = { label: "Skill actions", x: menu.x, y: menu.y, onClose: closeMenu, scrollParentId: sid("skills-list") };

    if (menu.kind === "section") {
      const { scope } = menu;
      const root = rootOf(scope);
      const empty = !skills.some((skill) => skill.scope === scope);
      return (
        <ContextMenu id={sid("skills-menu")} {...common}>
          <ContextMenuItem id={sid("skills-menu-new-skill")} icon={<Plus />} label="New skill…" disabled={!roots} onClick={pick(() => setDraft({ mode: "skill", scope, value: "" }))} />
          <ContextMenuItem id={sid("skills-menu-market")} icon={<Store />} label="Add from the marketplace…" onClick={pick(() => setMarket(true))} />
          <ContextMenuItem id={sid("skills-menu-reload")} icon={<RefreshCw />} label="Reload skills" onClick={pick(() => void refresh())} />
          <ContextMenuSeparator id={sid("skills-menu-separator-1")} />
          <ContextMenuItem
            id={sid("skills-menu-reveal-root")}
            icon={<ExternalLink />}
            label="Reveal skills folder"
            title={empty ? "The folder is created with the first skill." : (root ?? undefined)}
            disabled={!root || empty}
            onClick={pick(() => root && reveal(root))}
          />
          <ContextMenuItem id={sid("skills-menu-copy-root")} icon={<Copy />} label="Copy folder path" disabled={!root} onClick={pick(() => root && copyText(root))} />
        </ContextMenu>
      );
    }

    if (menu.kind === "skill") {
      const skill = skills.find((item) => item.id === menu.id);
      if (!skill) return null;
      const other: SkillScope = skill.scope === "project" ? "always" : "project";
      const command = slashCommands(skillsCatalog()).find((item) => item.skillId === skill.id)?.id ?? null;
      return (
        <ContextMenu id={sid("skills-menu")} {...common}>
          <ContextMenuItem id={sid("skills-menu-edit")} icon={<Pencil />} label={skill.hasSkillFile ? "Edit SKILL.md" : "Create SKILL.md"} onClick={pick(() => void editSkill(skill))} />
          <ContextMenuItem
            id={sid("skills-menu-toggle")}
            icon={skill.enabled ? <ToggleLeft /> : <ToggleRight />}
            label={skill.enabled ? "Stop listing for the agent" : "List for the agent"}
            onClick={pick(() => useSkills.getState().setEnabled(skill, !skill.enabled))}
          />
          <ContextMenuItem
            id={sid("skills-menu-copy-command")}
            icon={<SquareSlash />}
            label={command ? `Copy /${command}` : "Copy command"}
            title={command ? "Paste it into the composer to send this skill with a message." : "A skill needs a valid SKILL.md and a name with letters or digits to get a command."}
            disabled={!command}
            onClick={pick(() => command && copyText(`/${command}`))}
          />
          {skill.scope === "project" && skill.hasSkillFile ? (
            <ContextMenuItem id={sid("skills-menu-agent")} icon={<Sparkles />} label="Add SKILL.md to agent context" onClick={pick(() => addToAgent(`${skill.folder}/${SKILL_FILE}`))} />
          ) : null}
          <ContextMenuSeparator id={sid("skills-menu-separator-1")} />
          <ContextMenuItem id={sid("skills-menu-new-file")} icon={<FilePlus />} label="New file…" onClick={pick(() => startNew("file", skill.scope, skill.folder))} />
          <ContextMenuItem id={sid("skills-menu-new-folder")} icon={<FolderPlus />} label="New folder…" onClick={pick(() => startNew("folder", skill.scope, skill.folder))} />
          <ContextMenuSeparator id={sid("skills-menu-separator-2")} />
          <ContextMenuItem
            id={sid("skills-menu-move")}
            icon={<ArrowRightLeft />}
            label={`Move to ${SCOPE_TITLE[other]}`}
            title={other === "project" && !project ? "Open a project to move a skill into it." : undefined}
            disabled={other === "project" && !project}
            onClick={pick(() => moveTo(skill, other))}
          />
          <ContextMenuItem id={sid("skills-menu-reveal")} icon={<ExternalLink />} label="Reveal in file manager" onClick={pick(() => reveal(skill.path))} />
          <ContextMenuItem id={sid("skills-menu-copy-path")} icon={<Copy />} label="Copy path" onClick={pick(() => copyText(skill.path))} />
          <ContextMenuSeparator id={sid("skills-menu-separator-3")} />
          <ContextMenuItem
            id={sid("skills-menu-rename")}
            icon={<TextCursorInput />}
            label="Rename folder…"
            onClick={pick(() => setDraft({ mode: "rename", scope: skill.scope, target: skill.folder, value: skill.folder }))}
          />
          <ContextMenuItem id={sid("skills-menu-delete")} icon={<Trash2 />} label="Delete skill" danger onClick={pick(() => setPending({ scope: skill.scope, path: skill.folder, folder: true }))} />
        </ContextMenu>
      );
    }

    const { scope, path, folder } = menu;
    const absolute = fullPath(scope, path);
    const relative = scope === "project" ? projectFile(path) : path;
    return (
      <ContextMenu id={sid("skills-menu")} {...common}>
        {folder ? (
          <>
            <ContextMenuItem id={sid("skills-menu-new-file")} icon={<FilePlus />} label="New file…" onClick={pick(() => startNew("file", scope, path))} />
            <ContextMenuItem id={sid("skills-menu-new-folder")} icon={<FolderPlus />} label="New folder…" onClick={pick(() => startNew("folder", scope, path))} />
          </>
        ) : (
          <>
            <ContextMenuItem id={sid("skills-menu-open")} icon={<FileText />} label="Open" onClick={pick(() => openFile(scope, path, false))} />
            {scope === "project" ? (
              <>
                <ContextMenuItem id={sid("skills-menu-open-side")} icon={<Columns2 />} label="Open to the side" onClick={pick(() => openToSide(path))} />
                <ContextMenuItem id={sid("skills-menu-agent")} icon={<Sparkles />} label="Add to agent context" onClick={pick(() => addToAgent(path))} />
              </>
            ) : null}
          </>
        )}
        <ContextMenuSeparator id={sid("skills-menu-separator-1")} />
        <ContextMenuItem id={sid("skills-menu-reveal")} icon={<ExternalLink />} label="Reveal in file manager" disabled={!absolute} onClick={pick(() => absolute && reveal(absolute))} />
        <ContextMenuItem id={sid("skills-menu-copy-path")} icon={<Copy />} label="Copy path" disabled={!absolute} onClick={pick(() => absolute && copyText(absolute))} />
        <ContextMenuItem
          id={sid("skills-menu-copy-relative")}
          icon={<Copy />}
          label="Copy relative path"
          title={scope === "project" ? "Relative to the project" : "Relative to the skills folder"}
          onClick={pick(() => copyText(relative))}
        />
        <ContextMenuSeparator id={sid("skills-menu-separator-2")} />
        <ContextMenuItem id={sid("skills-menu-rename")} icon={<TextCursorInput />} label="Rename…" onClick={pick(() => setDraft({ mode: "rename", scope, target: path, value: fileName(path) }))} />
        <ContextMenuItem
          id={sid("skills-menu-delete")}
          icon={<Trash2 />}
          label={folder ? "Delete folder" : "Delete file"}
          danger
          onClick={pick(() => setPending({ scope, path, folder }))}
        />
      </ContextMenu>
    );
  };

  const nameInput = (id: string, depth: number, icon: ReactNode, placeholder: string) =>
    draft ? (
      <div id={sid(`${id}-row`)} className="flex items-center gap-1.5 py-0.5 pr-2" style={{ paddingLeft: 12 + depth * 12 }}>
        {icon}
        <input
          id={sid(id)}
          autoFocus
          value={draft.value}
          placeholder={placeholder}
          onChange={(event) => setDraft({ ...draft, value: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
            if (event.key === "Escape") setDraft(null);
          }}
          onBlur={() => void submit()}
          className="h-6 min-w-0 flex-1 rounded border border-sky-600 bg-zinc-950 px-1.5 text-xs text-zinc-100 outline-none"
        />
      </div>
    ) : null;

  const renderEntries = (scope: SkillScope, dir: string, depth: number): ReactNode => {
    const entries = children[dirKey(scope, dir)];
    const creating = draft && (draft.mode === "file" || draft.mode === "folder") && draft.scope === scope && draft.parent === dir ? draft : null;
    return (
      <>
        {creating
          ? nameInput(
              `skills-new-${scope}-${dir}`,
              depth,
              creating.mode === "folder" ? <Folder id={sid(`skills-new-icon-${scope}-${dir}`)} size={13} className="shrink-0 text-zinc-500" /> : <FileText id={sid(`skills-new-icon-${scope}-${dir}`)} size={13} className="shrink-0 text-zinc-500" />,
              creating.mode === "folder" ? "Folder name" : "File name",
            )
          : null}
        {entries === undefined ? (
          <p id={sid(`skills-loading-${scope}-${dir}`)} className="py-0.5 text-[11px] text-zinc-600" style={{ paddingLeft: 12 + depth * 12 + 18 }}>
            Loading…
          </p>
        ) : entries.length === 0 && !creating ? (
          <p id={sid(`skills-empty-${scope}-${dir}`)} className="py-0.5 text-[11px] text-zinc-600" style={{ paddingLeft: 12 + depth * 12 + 18 }}>
            Empty folder
          </p>
        ) : (
          entries.map((entry) => (
            <EntryRow
              key={entry.relativePath}
              sid={sid}
              scope={scope}
              entry={entry}
              depth={depth}
              open={expanded.has(dirKey(scope, entry.relativePath))}
              dragging={drag?.scope === scope && drag.path === entry.relativePath}
              dropHere={entry.kind === "folder" && isDropTarget(scope, entry.relativePath)}
              active={menuOn({ kind: "entry", scope, path: entry.relativePath, folder: entry.kind === "folder" })}
              onContextMenu={(event) => openMenu(event, { kind: "entry", scope, path: entry.relativePath, folder: entry.kind === "folder" })}
              renaming={draft?.mode === "rename" && draft.scope === scope && draft.target === entry.relativePath ? draft.value : null}
              onRenameChange={(value) => draft && setDraft({ ...draft, value })}
              onRenameSubmit={() => void submit()}
              onRenameCancel={() => setDraft(null)}
              onToggle={() => toggle(scope, entry.relativePath)}
              onOpen={(preview) => openFile(scope, entry.relativePath, preview)}
              onNewFile={() => {
                expand(scope, entry.relativePath);
                setDraft({ mode: "file", scope, parent: entry.relativePath, value: "" });
              }}
              onNewFolder={() => {
                expand(scope, entry.relativePath);
                setDraft({ mode: "folder", scope, parent: entry.relativePath, value: "" });
              }}
              onRename={() => setDraft({ mode: "rename", scope, target: entry.relativePath, value: entry.name })}
              onDelete={() => setPending({ scope, path: entry.relativePath, folder: entry.kind === "folder" })}
              onPointerDown={(event) => startDrag(event, scope, entry.relativePath, entry.kind === "folder")}
            >
              {entry.kind === "folder" && expanded.has(dirKey(scope, entry.relativePath)) ? renderEntries(scope, entry.relativePath, depth + 1) : null}
            </EntryRow>
          ))
        )}
      </>
    );
  };

  const searchTerm = searchQuery.trim().toLowerCase();
  const renderSection = (scope: SkillScope) => {
    const list = skills.filter((skill) => skill.scope === scope);
    const matchingSkills = searchTerm ? list.filter((skill) => {
      const name = skill.name.trim() || skill.folder;
      return name.toLowerCase().includes(searchTerm) || skill.description.toLowerCase().includes(searchTerm);
    }) : list;
    const root = scope === "always" ? roots?.always : roots?.project;
    const folderMissing = !root || (scope === "project" && list.length === 0);
    const revealTitle = !root ? "Skills are still loading." : folderMissing ? "The folder is created with the first skill." : root;
    const creating = draft?.mode === "skill" && draft.scope === scope;
    return (
      <section
        id={sid(`skills-${scope}`)}
        data-skill-drop-scope={scope}
        data-skill-drop-dir=""
        onContextMenu={(event) => openMenu(event, { kind: "section", scope })}
        className={cn("pb-2", isDropTarget(scope, "") && "bg-sky-500/10 ring-1 ring-sky-500/40 ring-inset")}
      >
        <div id={sid(`skills-${scope}-header`)} className={cn("group/section flex h-6 items-center gap-1 px-3", menuOn({ kind: "section", scope }) && "bg-zinc-800/70")}>
          <span id={sid(`skills-${scope}-title`)} className="min-w-0 flex-1 truncate text-[10px] font-semibold tracking-wide text-zinc-500 uppercase" title={root ?? undefined}>
            {SCOPE_TITLE[scope]}
          </span>
          <button
            id={sid(`skills-${scope}-reveal`)}
            type="button"
            title={revealTitle}
            aria-label={`Reveal ${SCOPE_TITLE[scope].toLowerCase()} skills folder`}
            disabled={folderMissing}
            onClick={(event) => {
              event.stopPropagation();
              if (root) reveal(root);
            }}
            className={cn(actionClass, "disabled:opacity-40")}
          >
            <ExternalLink id={sid(`skills-${scope}-reveal-icon`)} size={12} />
          </button>
          <button
            id={sid(`skills-${scope}-new`)}
            type="button"
            title={`New skill in ${root ?? SCOPE_TITLE[scope]}`}
            aria-label={`New skill for ${SCOPE_TITLE[scope].toLowerCase()}`}
            disabled={!roots}
            onClick={() => setDraft({ mode: "skill", scope, value: "" })}
            className={cn(actionClass, "disabled:opacity-40")}
          >
            <Plus id={sid(`skills-${scope}-new-icon`)} size={13} />
          </button>
        </div>
        {creating ? nameInput(`skills-new-skill-${scope}`, 0, <Folder id={sid(`skills-new-skill-icon-${scope}`)} size={13} className="shrink-0 text-zinc-500" />, "Skill name, such as postgres-migrations") : null}
        {matchingSkills.length === 0 && !creating ? (
          <p id={sid(`skills-${scope}-empty`)} className="px-3 py-1 text-xs text-zinc-600">
            {searchTerm ? "No matching skills." : scope === "project" ? "No skills in .ce-ade/skills yet. Use the store button to add one." : "No skills in the settings folder yet. Use the store button to add one."}
          </p>
        ) : null}
        {matchingSkills.map((skill) => (
          <SkillFolderRow
            key={skill.id}
            sid={sid}
            skill={skill}
            open={expanded.has(dirKey(scope, skill.folder))}
            focused={focusedSkill === dirKey(scope, skill.folder)}
            dragging={drag?.scope === scope && drag.path === skill.folder}
            dropHere={isDropTarget(scope, skill.folder)}
            active={menuOn({ kind: "skill", id: skill.id })}
            onContextMenu={(event) => openMenu(event, { kind: "skill", id: skill.id })}
            renaming={draft?.mode === "rename" && draft.scope === scope && draft.target === skill.folder ? draft.value : null}
            onRenameChange={(value) => draft && setDraft({ ...draft, value })}
            onRenameSubmit={() => void submit()}
            onRenameCancel={() => setDraft(null)}
            onToggle={() => selectSkill(skill)}
            onNewFile={() => {
              expand(scope, skill.folder);
              setDraft({ mode: "file", scope, parent: skill.folder, value: "" });
            }}
            onNewFolder={() => {
              expand(scope, skill.folder);
              setDraft({ mode: "folder", scope, parent: skill.folder, value: "" });
            }}
            onRename={() => setDraft({ mode: "rename", scope, target: skill.folder, value: skill.folder })}
            onDelete={() => setPending({ scope, path: skill.folder, folder: true })}
            onPointerDown={(event) => startDrag(event, scope, skill.folder, true)}
          >
            {expanded.has(dirKey(scope, skill.folder)) ? renderEntries(scope, skill.folder, 1) : null}
          </SkillFolderRow>
        ))}
      </section>
    );
  };

  const pendingSkill = pending && isTopLevel(pending.path);

  return (
    <div id={sid("skills-panel")} data-text-find="" className="flex min-h-0 flex-1 flex-col select-none">
      <div id={sid("skills-header")} className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id={sid("skills-title")} className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Skills
        </span>
        <button
          id={sid("skills-market")}
          type="button"
          title="Add a skill from skills.sh, GitHub, Claude, Codex, or Cursor"
          aria-label="Add a skill from the marketplace"
          onClick={() => setMarket(true)}
          className={cn(actionClass, "size-6")}
        >
          <Store id={sid("skills-market-icon")} size={14} />
        </button>
        <button id={sid("skills-refresh")} type="button" title="Reload skills from disk" aria-label="Reload skills" onClick={() => void refresh()} className={cn(actionClass, "size-6")}>
          <RefreshCw id={sid("skills-refresh-icon")} size={13} className={cn(loading && "animate-spin")} />
        </button>
      </div>
      <div id={sid("skills-search")} className="flex shrink-0 items-center gap-1.5 border-b border-zinc-800 px-3 py-1 focus-within:border-sky-600">
        <Search id={sid("skills-search-icon")} size={12} className="shrink-0 text-zinc-500" />
        <input
          id={sid("skills-search-input")}
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search skills"
          aria-label="Search skills by name or description"
          onChange={(event) => setSearchQuery(event.target.value)}
          className="h-6 min-w-0 flex-1 bg-transparent text-xs text-zinc-200 outline-none select-text placeholder:text-zinc-600"
        />
        {searchQuery ? (
          <button
            id={sid("skills-search-clear")}
            type="button"
            title="Clear search"
            aria-label="Clear search"
            onClick={() => {
              setSearchQuery("");
              searchInputRef.current?.focus();
            }}
            className={actionClass}
          >
            <X id={sid("skills-search-clear-icon")} size={12} />
          </button>
        ) : null}
      </div>
      {notice || loadError ? (
        <p id={sid("skills-notice")} className="shrink-0 px-3 pb-2 text-xs text-amber-300">
          {notice ?? loadError}
        </p>
      ) : null}

      <div id={sid("skills-list")} className={cn("min-h-0 flex-1 overflow-y-auto pt-2 pb-2", drag && "cursor-grabbing [&_*]:cursor-grabbing")}>
        {project ? (
          renderSection("project")
        ) : (
          <p id={sid("skills-no-project")} className="px-3 pb-3 text-xs text-zinc-500">
            Open a project to keep skills in its .ce-ade/skills folder.
          </p>
        )}
        {renderSection("always")}
        {pluginItems.map(({current},i)=>current.selected.length ? (
          <details id={sid("skills-plugin-"+i)} key={current.info.id} className="px-3 py-1 text-xs text-zinc-400">
            <summary id={sid("skills-plugin-label-"+i)}>Plugin · {current.info.id}</summary>
            {current.selected.filter(name=>name.toLowerCase().includes(searchQuery.toLowerCase())).map((name,j)=>(
              <p id={sid("skills-plugin-item-"+i+"-"+j)} key={name} className="select-text break-all py-1">/{current.info.id}:{name.split("/").pop()||current.info.id.split("/")[1]}</p>
            ))}
          </details>
        ):null)}
      </div>
      {renderMenu()}
      {market ? (
        <SkillMarketDialog
          project={project}
          skills={skills}
          sid={sid}
          onClose={() => setMarket(false)}
          onInstalled={(scope, folders) => {
            for (const folder of folders) expand(scope, folder);
          }}
        />
      ) : null}
      <ActionConfirmDialog
        id={sid("skills-delete-dialog")}
        title={pendingSkill ? "Delete skill" : pending?.folder ? "Delete folder" : "Delete file"}
        copy={
          pending
            ? pendingSkill
              ? `Move the "${pending.path}" skill and all of its files to the Recycle Bin?`
              : `Move ${pending.path} ${pending.folder ? "and everything in it " : ""}to the Recycle Bin?`
            : ""
        }
        confirmLabel="Delete"
        confirmTone="destructive"
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

type RowActions = {
  sid: (id: string) => string;
  open: boolean;
  dragging: boolean;
  dropHere: boolean;
  /** Its context menu is open. */
  active: boolean;
  renaming: string | null;
  onRenameChange: (value: string) => void;
  onRenameSubmit: () => void;
  onRenameCancel: () => void;
  onToggle: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onRename: () => void;
  onDelete: () => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  children: ReactNode;
};

function RenameInput({ id, value, onChange, onSubmit, onCancel }: { id: string; value: string; onChange: (value: string) => void; onSubmit: () => void; onCancel: () => void }) {
  return (
    <input
      id={id}
      autoFocus
      value={value}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.value)}
      onFocus={(event) => {
        const dot = event.target.value.lastIndexOf(".");
        event.target.setSelectionRange(0, dot > 0 ? dot : event.target.value.length);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") onSubmit();
        if (event.key === "Escape") onCancel();
      }}
      onBlur={onSubmit}
      className="h-5 min-w-0 flex-1 rounded border border-sky-600 bg-zinc-950 px-1 text-xs text-zinc-100 outline-none"
    />
  );
}

function RowButton({ id, label, onClick, children, danger }: { id: string; label: string; onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(actionClass, danger && "hover:text-red-300")}
    >
      {children}
    </button>
  );
}

function SkillFolderRow({ skill, focused, ...row }: RowActions & { skill: Skill; focused: boolean }) {
  const { sid } = row;
  const key = `${skill.scope}-${skill.folder}`;
  const label = skill.name.trim() || skill.folder;
  const sent = skillIsSent(skill);
  const description = Array.from(skill.description);
  const detail = skill.error ?? (description.length > 200 ? `${description.slice(0, 199).join("")}…` : skill.description);
  return (
    <div id={sid(`skill-${key}`)} className={cn(focused && "bg-zinc-900/60")}>
      <div
        id={sid(`skill-row-${key}`)}
        data-skill-drop-scope={skill.scope}
        data-skill-drop-dir={skill.folder}
        title={skill.path}
        onPointerDown={row.onPointerDown}
        onContextMenu={row.onContextMenu}
        className={cn(
          "group relative flex w-full items-start gap-1.5 py-1 pr-2 pl-[25px] hover:bg-zinc-900/70",
          (focused || row.active) && "bg-zinc-800/70",
          row.dragging && "opacity-40",
          row.dropHere && "bg-sky-500/15 ring-1 ring-sky-500/50 ring-inset",
        )}
      >
        <button
          id={sid(`skill-toggle-${key}`)}
          type="button"
          aria-pressed={skill.enabled}
          aria-label={skill.enabled ? `Stop listing ${label} for the agent` : `List ${label} for the agent`}
          title={skill.enabled ? "Listed for the agent with each message" : "Not listed for the agent"}
          onClick={() => useSkills.getState().setEnabled(skill, !skill.enabled)}
          className={cn(
            "mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded border",
            skill.enabled ? "border-sky-500 bg-sky-600 text-white" : "border-zinc-600 text-transparent hover:border-zinc-400",
          )}
        >
          <Check id={sid(`skill-toggle-icon-${key}`)} size={10} strokeWidth={3} />
        </button>
        {row.renaming !== null ? (
          <RenameInput id={sid(`skill-rename-${key}`)} value={row.renaming} onChange={row.onRenameChange} onSubmit={row.onRenameSubmit} onCancel={row.onRenameCancel} />
        ) : (
          <button
            id={sid(`skill-select-${key}`)}
            type="button"
            data-skill-disclosure=""
            aria-expanded={row.open}
            onClick={row.onToggle}
            className="min-w-0 flex-1 cursor-pointer rounded text-left focus-visible:outline-1 focus-visible:outline-sky-500"
          >
            <ChevronRight id={sid(`skill-chevron-${key}`)} size={13} className={cn("absolute top-1.5 left-1.5 text-zinc-500 transition-transform", row.open && "rotate-90")} />
            <span id={sid(`skill-copy-${key}`)} className="block">
              <span id={sid(`skill-name-${key}`)} className={cn("block truncate text-xs", sent ? "text-zinc-200" : "text-zinc-500")}>
                {label}
                {label !== skill.folder ? <span id={sid(`skill-folder-${key}`)} className="ml-1.5 text-[10px] text-zinc-600">{skill.folder}</span> : null}
              </span>
              {detail ? (
                <span id={sid(`skill-description-${key}`)} className={cn("block text-[11px]", focused && row.open ? "wrap-break-word" : "truncate", skill.error ? "text-amber-300/80" : "text-zinc-500")} title={skill.error ?? skill.description}>
                  {detail}
                </span>
              ) : null}
            </span>
          </button>
        )}
        <span id={sid(`skill-actions-${key}`)} className={cn("flex shrink-0 flex-col justify-between gap-0.5 self-stretch group-focus-within:opacity-100 group-hover:opacity-100", !focused && "opacity-0")}>
          <span id={sid(`skill-primary-actions-${key}`)} className="flex items-center gap-0.5">
            <RowButton id={sid(`skill-rename-button-${key}`)} label="Rename folder" onClick={row.onRename}>
              <TextCursorInput id={sid(`skill-rename-icon-${key}`)} size={12} />
            </RowButton>
            <RowButton id={sid(`skill-delete-${key}`)} label="Delete skill" onClick={row.onDelete} danger>
              <Trash2 id={sid(`skill-delete-icon-${key}`)} size={12} />
            </RowButton>
          </span>
          {row.open && focused ? (
            <span id={sid(`skill-detail-actions-${key}`)} className="flex items-center justify-between">
              <RowButton id={sid(`skill-new-file-${key}`)} label="New file" onClick={row.onNewFile}>
                <FilePlus id={sid(`skill-new-file-icon-${key}`)} size={12} />
              </RowButton>
              <RowButton id={sid(`skill-new-folder-${key}`)} label="New folder" onClick={row.onNewFolder}>
                <FolderPlus id={sid(`skill-new-folder-icon-${key}`)} size={12} />
              </RowButton>
            </span>
          ) : null}
        </span>
      </div>
      {row.children}
    </div>
  );
}

function EntryRow({ scope, entry, depth, onOpen, ...row }: RowActions & { scope: SkillScope; entry: DirEntry; depth: number; onOpen: (preview: boolean) => void }) {
  const { sid } = row;
  const key = `${scope}-${entry.relativePath}`;
  const folder = entry.kind === "folder";
  const Icon = folder ? (row.open ? FolderOpen : Folder) : FileText;
  return (
    <div id={sid(`skill-entry-${key}`)}>
      <div
        id={sid(`skill-entry-row-${key}`)}
        data-skill-drop-scope={scope}
        data-skill-drop-dir={folder ? entry.relativePath : dirName(entry.relativePath)}
        onClick={() => (folder ? row.onToggle() : onOpen(true))}
        onDoubleClick={() => {
          if (!folder) onOpen(false);
        }}
        onPointerDown={row.onPointerDown}
        onContextMenu={row.onContextMenu}
        className={cn(
          "group flex h-6 w-full cursor-pointer items-center gap-1.5 pr-2 hover:bg-zinc-900/70",
          row.active && "bg-zinc-800/70",
          row.dragging && "opacity-40",
          row.dropHere && "bg-sky-500/15 ring-1 ring-sky-500/50 ring-inset",
        )}
        style={{ paddingLeft: 6 + depth * 12 }}
      >
        <ChevronRight id={sid(`skill-entry-chevron-${key}`)} size={13} className={cn("shrink-0 text-zinc-500 transition-transform", !folder && "invisible", row.open && "rotate-90")} />
        <Icon id={sid(`skill-entry-icon-${key}`)} size={13} className={cn("shrink-0", folder ? "text-zinc-400" : entry.name === SKILL_FILE ? "text-sky-300" : "text-zinc-500")} />
        {row.renaming !== null ? (
          <RenameInput id={sid(`skill-entry-rename-${key}`)} value={row.renaming} onChange={row.onRenameChange} onSubmit={row.onRenameSubmit} onCancel={row.onRenameCancel} />
        ) : (
          <span id={sid(`skill-entry-name-${key}`)} className="min-w-0 flex-1 truncate text-xs text-zinc-300">
            {entry.name}
          </span>
        )}
        <span id={sid(`skill-entry-actions-${key}`)} className="flex shrink-0 items-center gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          {folder ? (
            <>
              <RowButton id={sid(`skill-entry-new-file-${key}`)} label="New file" onClick={row.onNewFile}>
                <FilePlus id={sid(`skill-entry-new-file-icon-${key}`)} size={12} />
              </RowButton>
              <RowButton id={sid(`skill-entry-new-folder-${key}`)} label="New folder" onClick={row.onNewFolder}>
                <FolderPlus id={sid(`skill-entry-new-folder-icon-${key}`)} size={12} />
              </RowButton>
            </>
          ) : null}
          <RowButton id={sid(`skill-entry-rename-button-${key}`)} label="Rename" onClick={row.onRename}>
            <TextCursorInput id={sid(`skill-entry-rename-icon-${key}`)} size={12} />
          </RowButton>
          <RowButton id={sid(`skill-entry-delete-${key}`)} label={folder ? "Delete folder" : "Delete file"} onClick={row.onDelete} danger>
            <Trash2 id={sid(`skill-entry-delete-icon-${key}`)} size={12} />
          </RowButton>
        </span>
      </div>
      {row.children}
    </div>
  );
}
