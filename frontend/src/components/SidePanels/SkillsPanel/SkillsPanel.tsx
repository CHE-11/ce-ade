import { Check, ChevronRight, Copy, ExternalLink, Folder, FolderOpen, FolderPlus, Globe, Minus, Plus, RefreshCw, Search, Store, TextCursorInput, ToggleLeft, ToggleRight, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { SkillMarketDialog } from "./SkillMarketDialog";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { cn } from "../../../lib/cn";
import { copyLibrarySkills, panelSkills, skillCounts, skillDropTarget, skillGroupChecked, skillTree, type SkillNode } from "../../../lib/skill-tree";
import { revealInExplorer } from "../../../lib/git-client";
import { disposeDocument, renameDocument } from "../../../lib/monaco/documents";
import { openSavedProject } from "../../../lib/open-project";
import { useEditor } from "../../../lib/stores/editor";
import { useLayout } from "../../../lib/stores/layout";
import { useProjects } from "../../../lib/stores/projects";
import { usePlugins } from "@/lib/stores/plugins";
import {
  createSkill,
  PROJECT_SKILLS_DIR,
  SKILL_FILE,
  skillFileTarget,
  skillIsSent,
  skillKey,
  useSkills,
  type Skill,
  type SkillScope,
} from "../../../lib/stores/skills";
import { messageOf } from "../../../lib/tree";
import { moveSkill, deleteProjectPath, renameProjectPath } from "../../../lib/workbench-client";

type Draft =
  | { mode: "skill"; scope: SkillScope; value: string }
  | { mode: "rename"; scope: SkillScope; target: string; value: string };

type MenuTarget = { kind: "section"; scope: SkillScope } | { kind: "skill"; id: string } | { kind: "folder"; path: string };
type Menu = MenuTarget & { x: number; y: number };
type DragSource = Skill | Skill[];

const SCOPE_TITLE: Record<SkillScope, string> = { library: "Library", project: "This project", always: "Every project" };
const actionClass = "flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200";
const NAME_INVALID = /[<>:"|?*\\/\u0000-\u001f]/;

function inside(path: string, parent: string) {
  return path === parent || path.startsWith(`${parent}/`);
}

function nameError(value: string) {
  if (!value) return "Enter a name.";
  if (NAME_INVALID.test(value)) return "Names cannot contain < > : \" | ? * / \\ or control characters.";
  if (value === "." || value === ".." || /[ .]$/.test(value)) return "Names cannot end with a space or a period.";
  return null;
}

export function SkillsPanel({ project, instance, onReveal }: { project: string | null; instance?: string; onReveal: (path: string, expand?: boolean) => void }) {
  const sid = useCallback((id: string) => (instance ? `${instance}-${id}` : id), [instance]);
  const ready = useSkills((state) => state.ready);
  const roots = useSkills((state) => state.roots);
  const entries = useSkills((state) => state.skills);
  const rootSkills = useSkills((state) => state.rootSkills);
  const skills = useMemo(() => panelSkills([...rootSkills, ...entries]), [entries, rootSkills]);
  const isRootSkill = (scope: SkillScope) => rootSkills.some(skill => skill.scope === scope);
  const canCreate = (scope: SkillScope) => roots && !isRootSkill("library") && !isRootSkill(scope);
  const pluginItems = usePlugins((state) => state.items);
  const loadError = useSkills((state) => state.error);
  const loading = useSkills((state) => state.loading);
  const [searchQuery, setSearchQuery] = useState("");
  const [userCreatedOnly, setUserCreatedOnly] = useState(false);
  const [showDescriptions, setShowDescriptions] = useState(true);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<Skill | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [collapsed, setCollapsed] = useState<Partial<Record<SkillScope, boolean>>>({});
  const [copying, setCopying] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; active: boolean; source: DragSource } | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const [market, setMarket] = useState(false);
  const [openingProject, setOpeningProject] = useState(false);
  const closeMenu = useCallback(() => setMenu(null), []);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    useSkills.getState().setProject(project);
  }, [project, ready]);

  useEffect(() => {
    drag.current = null;
    setDrop(null);
    setMarket(false);
    setNotice(null);
    setPending(null);
    setDraft(null);
    setMenu(null);
  }, [project]);

  useEffect(() => {
    const onFocus = () => void useSkills.getState().refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const refresh = () => useSkills.getState().refresh();

  const openSkill = (scope: SkillScope, folder: string) => {
    if (!roots) return;
    const relative = folder ? `${folder}/${SKILL_FILE}` : SKILL_FILE;
    if (scope === "project") useEditor.getState().openFile(`${PROJECT_SKILLS_DIR}/${relative}`, { preview: false });
    else useEditor.getState().openSkillFile(roots[scope], relative);
  };

  const retargetTabs = (scope: SkillScope, from: string, to: string) => {
    if (!roots) return;
    if (scope !== "project") {
      useEditor.getState().renameSkillFiles(roots[scope], from, to);
      return;
    }
    if (!project || useEditor.getState().project !== project) return;
    const fromPath = `${PROJECT_SKILLS_DIR}/${from}`;
    const toPath = `${PROJECT_SKILLS_DIR}/${to}`;
    useEditor.getState().renamePath(fromPath, toPath);
    renameDocument(project, fromPath, toPath);
  };

  const closeTabs = (scope: SkillScope, path: string) => {
    if (!roots) return;
    if (scope !== "project") {
      useEditor.getState().closeSkillFiles(roots[scope], path);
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

  const run = async (work: () => Promise<void>) => {
    try {
      await work();
      if (project === useSkills.getState().project) setNotice(null);
    } catch (caught) {
      if (project === useSkills.getState().project) setNotice(messageOf(caught));
    }
  };

  const relocate = async (scope: SkillScope, folder: string, target: string) => {
    if (!roots) return;
    const from = skillFileTarget(roots, project, scope, folder);
    const to = skillFileTarget(roots, project, scope, target);
    await renameProjectPath(from.base, from.path, to.path);
    retargetTabs(scope, folder, target);
    useSkills.getState().carryDisabled(skillKey(project, scope, folder), skillKey(project, scope, target));
    await refresh();
  };

  const openSkillsProject = async () => {
    if (!roots || openingProject) return;
    setOpeningProject(true);
    try {
      const skillsProject = await useProjects.getState().ensure(roots.shared);
      if (!(await openSavedProject(skillsProject.id))) return;
      const layout = useLayout.getState();
      layout.update({ projectsExplorerProjectId: skillsProject.id });
      layout.showTool("projects");
      setNotice(null);
    } catch (caught) {
      setNotice(messageOf(caught));
    } finally {
      setOpeningProject(false);
    }
  };

  const submit = async () => {
    const current = draftRef.current;
    if (!current) return;
    draftRef.current = null;
    setDraft(null);
    const value = current.value.trim();
    if (!value) return;
    if (!roots) return;
    await run(async () => {
      if (current.mode === "skill") {
        const folder = await createSkill(current.scope, value);
        if (project === useSkills.getState().project) openSkill(current.scope, folder);
        return;
      }
      const { scope, target } = current;
      const renamed = target.slice(0, target.lastIndexOf("/") + 1) + value;
      if (renamed === target) return;
      const problem = nameError(value);
      if (problem) throw new Error(problem);
      await relocate(scope, target, renamed);
    });
  };

  const removing = pending?.scope === "always";
  const moveToLibrary = removing && pending.hasSkillFile && !skills.some(
    (skill) => skill.scope === "library" && skill.folder === pending.folder && skill.hasSkillFile,
  );

  const confirmDelete = async () => {
    if (!pending || !roots) return;
    const { scope, folder } = pending;
    setPending(null);
    await run(async () => {
      closeTabs(scope, folder);
      if (moveToLibrary) {
        await moveSkill(project, "always", folder, "library");
      } else {
        const target = skillFileTarget(roots, project, scope, folder);
        await deleteProjectPath(target.base, target.path);
      }
      await refresh();
    });
  };

  const openMenu = (event: ReactMouseEvent<HTMLElement>, target: MenuTarget) => {
    if ((event.target as HTMLElement).closest("input")) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({ ...target, x: event.clientX, y: event.clientY });
  };

  const pick = (work: () => void) => () => {
    setMenu(null);
    work();
  };

  const rootOf = (scope: SkillScope) => roots?.[scope] ?? null;

  const copyText = (text: string) => void run(() => navigator.clipboard.writeText(text));

  const reveal = (path: string) => void run(() => revealInExplorer(path));

  const startCreate = (scope: SkillScope) => {
    setCollapsed((current) => ({ ...current, [scope]: false }));
    setDraft({ mode: "skill", scope, value: "" });
  };

  const copySkills = async (selection: Skill[], to: "project" | "always") => {
    if (copying || (to === "project" && !project)) return;
    setCopying(true);
    setNotice(null);
    try {
      const destination = skills.filter((skill) => skill.scope === to);
      const { copied, skipped, failures } = await copyLibrarySkills(selection, destination, (folder) =>
        moveSkill(project, "library", folder, to),
      );
      await refresh();
      if (project !== useSkills.getState().project) return;
      if (copied) setCollapsed((current) => ({ ...current, [to]: false }));
      const result = [`Copied ${copied} to ${SCOPE_TITLE[to]}.`];
      if (skipped) result.push(`Skipped ${skipped} already present or missing SKILL.md.`);
      if (failures.length) result.push(`${failures.length} failed. ${failures[0]}`);
      if (selection.length > 1 || skipped || failures.length) setNotice(result.join(" "));
    } finally {
      setCopying(false);
    }
  };

  useEffect(() => {
    const target = drop && document.getElementById(drop);
    if (!target || !target.hasAttribute("data-skill-composer")) return;
    target.dataset.skillOver = "";
    return () => { delete target.dataset.skillOver; };
  }, [drop]);

  const dropAt = (source: DragSource, x: number, y: number) => {
    const hit = document.elementFromPoint(x, y);
    const composer = hit?.closest<HTMLElement>("[data-skill-composer]");
    if (composer && !Array.isArray(source) && !source.error && composer.dataset.skillComposer === (project ?? "")) {
      return {
        id: composer.id,
        apply: () => composer.dispatchEvent(new CustomEvent("ce-ade-skill-drop", { detail: source.id })),
      };
    }
    const target = hit?.closest<HTMLElement>("[data-skill-drop]");
    if (!target || target.closest("[data-skills-panel]")?.id !== sid("skills-panel")) return null;
    const scope = target.dataset.skillDrop;
    if (scope !== "library" && scope !== "always" && scope !== "project") return null;
    if (isRootSkill(scope) || (scope === "project" && !project)) return null;
    const parent = target.dataset.skillFolder;
    // Keep whole-section drops for Library copies. Moving to the root requires the header.
    if (Array.isArray(source) || parent === undefined || (!parent && source.scope !== scope)) {
      if (scope === "library" || (!Array.isArray(source) && source.scope !== "library")) return null;
      return { id: sid(`skills-${scope}`), apply: () => copySkills(Array.isArray(source) ? source : [source], scope) };
    }
    const folder = skillDropTarget(source, scope, parent);
    if (!folder) return null;
    return {
      id: target.id,
      apply: () => run(async () => {
        if (source.scope === scope) {
          await relocate(scope, source.folder, folder);
        } else {
          await moveSkill(project, source.scope, source.folder, scope, folder);
          await refresh();
        }
        if (project !== useSkills.getState().project) return;
        setCollapsed(current => ({ ...current, [scope]: false }));
        const group = document.getElementById(sid(`skills-group-${scope}-${encodeURIComponent(parent)}`));
        if (group instanceof HTMLDetailsElement) group.open = true;
      }),
    };
  };

  const skillDrag = (source: DragSource): HTMLAttributes<HTMLElement> => ({
    onPointerDown(event) {
      if (copying || event.button !== 0 || !event.isPrimary) return;
      drag.current = { x: event.clientX, y: event.clientY, active: false, source };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event) {
      const start = drag.current;
      if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      if (!start.active && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
      start.active = true;
      const list = listRef.current;
      if (list) {
        const rect = list.getBoundingClientRect();
        if (event.clientX >= rect.left && event.clientX <= rect.right) {
          if (event.clientY >= rect.top && event.clientY < rect.top + 18) list.scrollTop -= 8;
          if (event.clientY <= rect.bottom && event.clientY > rect.bottom - 18) list.scrollTop += 8;
        }
      }
      setDrop(dropAt(start.source, event.clientX, event.clientY)?.id ?? "");
    },
    onPointerUp(event) {
      if (!drag.current?.active || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const to = dropAt(drag.current.source, event.clientX, event.clientY);
      setDrop(null);
      if (to) void to.apply();
    },
    onLostPointerCapture: () => setDrop(null),
    onClickCapture(event) {
      // A completed drag must not also toggle the summary or open the editor.
      if (event.detail && drag.current?.active) {
        event.preventDefault();
        event.stopPropagation();
      }
      drag.current = null;
    },
  });

  const renderMenu = () => {
    if (!menu) return null;
    const common = { label: "Skill actions", x: menu.x, y: menu.y, onClose: closeMenu, scrollParentId: sid("skills-list") };

    if (menu.kind === "section") {
      const { scope } = menu;
      const root = rootOf(scope);
      const empty = scope === "project" && !skills.some((skill) => skill.scope === scope);
      return (
        <ContextMenu id={sid("skills-menu")} {...common}>
          <ContextMenuItem id={sid("skills-menu-new-skill")} icon={<Plus />} label="New skill…" disabled={!canCreate(scope)} onClick={pick(() => startCreate(scope))} />
          <ContextMenuItem id={sid("skills-menu-market")} icon={<Store />} label="Browse the marketplace…" onClick={pick(() => setMarket(true))} />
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

    const copyActions = (selection: Skill[]) => {
      const disabled = copying || !selection.some((skill) => skill.hasSkillFile);
      return (
        <>
          <ContextMenuItem id={sid("skills-copy-project")} icon={<Copy />} label="Copy to This project" disabled={!project || disabled || isRootSkill("project")} onClick={pick(() => void copySkills(selection, "project"))} />
          <ContextMenuItem id={sid("skills-copy-always")} icon={<Copy />} label="Copy to Every project" disabled={disabled || isRootSkill("always")} onClick={pick(() => void copySkills(selection, "always"))} />
        </>
      );
    };
    if (menu.kind === "folder") {
      const selection = skills.filter((item) => item.scope === "library" && item.folder.startsWith(`${menu.path}/`));
      return <ContextMenu id={sid("skills-menu")} {...common}>{copyActions(selection)}</ContextMenu>;
    }
    const skill = skills.find((item) => item.id === menu.id);
    if (!skill) return null;
    return (
      <ContextMenu id={sid("skills-menu")} {...common}>
        {skill.scope === "library" ? copyActions([skill]) : <ContextMenuItem
          id={sid("skills-menu-toggle")}
          icon={skill.enabled ? <ToggleLeft /> : <ToggleRight />}
          label={skill.enabled ? "Stop listing for the agent" : "List for the agent"}
          onClick={pick(() => useSkills.getState().setEnabled(skill, !skill.enabled))}
        />}
        <ContextMenuItem id={sid("skills-menu-rename")} icon={<TextCursorInput />} label="Rename folder…" onClick={pick(() => startRename(skill))} />
        <ContextMenuItem
          id={sid("skills-menu-delete")}
          icon={skill.scope === "always" ? <Minus /> : <Trash2 />}
          label={skill.scope === "always" ? "Remove from Every project" : "Delete skill"}
          danger={skill.scope !== "always"}
          onClick={pick(() => setPending(skill))}
        />
      </ContextMenu>
    );
  };

  const startRename = (skill: Skill) => setDraft({ mode: "rename", scope: skill.scope, target: skill.folder, value: skill.folder.slice(skill.folder.lastIndexOf("/") + 1) });

  const nameInput = (id: string) => draft && (
    <RenameInput
      id={sid(id)}
      value={draft.value}
      onChange={(value) => setDraft({ ...draft, value })}
      onSubmit={() => void submit()}
      onCancel={() => setDraft(null)}
    />
  );

  const searchTerm = searchQuery.trim().toLowerCase();
  const dragging = drop !== null ? drag.current?.source : null;
  const dragScope = Array.isArray(dragging) ? "library" : dragging?.scope;
  const dropHighlight = "bg-sky-950/50 ring-1 ring-inset ring-sky-600";
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const destinations = [
    { scope: "project", badge: "TP", Icon: FolderPlus, color: "bg-sky-500/15 text-sky-300" },
    { scope: "always", badge: "EP", Icon: Globe, color: "bg-violet-500/15 text-violet-300" },
  ] as const;

  const renderSection = (scope: SkillScope) => {
    const list = skills.filter((skill) => skill.scope === scope);
    const rootOnly = isRootSkill(scope);
    const { total, enabled } = skillCounts(list);
    const expanded = !collapsed[scope];
    const matchingSkills = new Set(list.filter((skill) => {
      if (userCreatedOnly && !skill.userCreated) return false;
      const name = skill.name.trim() || skill.folder;
      return name.toLowerCase().includes(searchTerm) || skill.folder.toLowerCase().includes(searchTerm) || skill.description.toLowerCase().includes(searchTerm);
    }));
    const root = rootOf(scope);
    const folderMissing = !root || (scope === "project" && list.length === 0);
    const openId = scope === "always" ? "skills-open-as-project" : scope === "library" ? "skills-library-open-as-project" : "skills-project-open-in-explorer";
    const revealTitle = !root ? "Skills are still loading." : folderMissing ? "The folder is created with the first skill." : root;
    const creating = draft?.mode === "skill" && draft.scope === scope;
    return (
      <section
        id={sid(`skills-${scope}`)}
        onContextMenu={(event) => openMenu(event, { kind: "section", scope })}
        data-skill-drop={scope === "library" ? undefined : scope}
        className={cn("pb-2", drop === sid(`skills-${scope}`) && dropHighlight)}
      >
        <div
          id={sid(`skills-${scope}-header`)}
          data-skill-drop={scope}
          data-skill-folder=""
          className={cn("flex h-6 items-center gap-1 px-3", menu?.kind === "section" && menu.scope === scope && "bg-zinc-800/70", drop === sid(`skills-${scope}-header`) && dropHighlight)}
        >
          {scope === "always" && !rootOnly && <SkillGroupToggle id={sid("skills-always-toggle")} label={SCOPE_TITLE[scope]} skills={list} />}
          <button
            id={sid(`skills-${scope}-disclosure`)}
            type="button"
            aria-expanded={expanded}
            aria-controls={sid(`skills-${scope}-content`)}
            title={root ?? undefined}
            onClick={() => setCollapsed((current) => ({ ...current, [scope]: !current[scope] }))}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded text-zinc-400 hover:text-zinc-100 focus-visible:outline-sky-500"
          >
            <ChevronRight id={sid(`skills-${scope}-arrow`)} size={13} className={cn("shrink-0", expanded && "rotate-90")} />
            <span id={sid(`skills-${scope}-title`)} className="truncate text-[10px] font-semibold tracking-wide uppercase">
              {SCOPE_TITLE[scope]}
            </span>
            <span id={sid(`skills-${scope}-total`)} title="Total skills" className="shrink-0 rounded-full bg-zinc-800 px-1.5 text-[10px] leading-4 text-zinc-300 tabular-nums">
              {total}<span id={sid(`skills-${scope}-total-label`)} className="sr-only"> total skills</span>
            </span>
            {scope !== "library" && !rootOnly && (
              <span id={sid(`skills-${scope}-enabled`)} title="Enabled skills" className="flex shrink-0 items-center gap-0.5 rounded-full bg-sky-950 px-1.5 text-[10px] leading-4 text-sky-300 tabular-nums">
                <Check id={sid(`skills-${scope}-enabled-icon`)} size={10} />
                {enabled}<span id={sid(`skills-${scope}-enabled-label`)} className="sr-only"> enabled skills</span>
              </span>
            )}
          </button>
          <button
            id={sid(openId)}
            type="button"
            title={scope === "project" ? (folderMissing ? revealTitle : "Open project skills folder in Explorer") : "Open the shared skills folder as one project"}
            aria-label={scope === "project" ? "Open project skills folder in Explorer" : "Open as Project"}
            disabled={scope === "project" ? folderMissing : !roots || openingProject}
            onClick={() => {
              if (scope === "project") onReveal(PROJECT_SKILLS_DIR, true);
              else void openSkillsProject();
            }}
            className={cn(actionClass, "disabled:opacity-40")}
          >
            <FolderOpen id={sid(`${openId}-icon`)} size={13} />
          </button>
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
            title={scope === "library" ? "New skill in Library" : `Create in Library and copy to ${SCOPE_TITLE[scope]}`}
            aria-label={`New skill for ${SCOPE_TITLE[scope].toLowerCase()}`}
            disabled={!canCreate(scope)}
            onClick={() => startCreate(scope)}
            className={cn(actionClass, "disabled:opacity-40")}
          >
            <Plus id={sid(`skills-${scope}-new-icon`)} size={13} />
          </button>
        </div>
        <div id={sid(`skills-${scope}-content`)} hidden={!expanded}>
          {creating ? (
            <div id={sid(`skills-new-skill-${scope}-row`)} className="flex px-3 py-1">
              {nameInput(`skills-new-skill-${scope}`)}
            </div>
          ) : null}
          {matchingSkills.size === 0 && !creating ? (
            <p id={sid(`skills-${scope}-empty`)} className="px-3 py-1 text-xs text-zinc-600">
              {searchTerm || userCreatedOnly ? "No matching skills." : scope === "library" ? "Create a skill with + or import a local skill from the store menu, then drag a skill or folder to a project section." : scope === "project" ? "No skills in .ce-ade/skills yet. Drag a Library skill here or import a local skill." : "Drop a Library skill here to use it in every project."}
            </p>
          ) : null}
          {skillTree(list).map(function renderNode(node: SkillNode): ReactNode {
            if (node.kind === "folder") {
              if (!node.skills.some((skill) => matchingSkills.has(skill))) return null;
              const id = `skills-group-${scope}-${encodeURIComponent(node.path)}`;
              return (
                <details id={sid(id)} key={`${root}/${node.path}`} open={Boolean(searchTerm || userCreatedOnly)} className="[&[open]>summary>svg:first-child]:rotate-90">
                  <summary
                    id={sid(`${id}-summary`)}
                    data-skill-drop={scope}
                    data-skill-folder={node.path}
                    className={cn("flex cursor-pointer list-none items-center gap-1.5 py-1 pl-3 pr-2 text-[13px] text-zinc-300 hover:bg-zinc-900/70 focus-visible:outline-sky-500", drop === sid(`${id}-summary`) && dropHighlight)}
                    title={scope === "library" ? `Drag to copy all skills in ${node.path} or right-click for options` : node.path}
                    {...(scope === "library" && skillDrag(node.skills))}
                    onContextMenu={scope === "library" ? (event) => openMenu(event, { kind: "folder", path: node.path }) : undefined}
                  >
                    <ChevronRight id={sid(`${id}-arrow`)} size={13} className="shrink-0 text-zinc-500" />
                    {scope !== "library" && <SkillGroupToggle id={sid(`${id}-toggle`)} label={node.path} skills={node.skills} />}
                    <Folder id={sid(`${id}-icon`)} size={14} className="shrink-0 text-zinc-400" />
                    <span id={sid(`${id}-name`)} className="truncate">{node.name}</span>
                  </summary>
                  <div id={sid(`${id}-children`)} className="ml-4 border-l border-zinc-800">
                    {node.children.map(renderNode)}
                  </div>
                </details>
              );
            }
            const { skill } = node;
            if (!matchingSkills.has(skill)) return null;
            const key = `${scope}-${encodeURIComponent(skill.folder)}`;
            const label = skill.name.trim() || skill.folder;
            const renaming = draft?.mode === "rename" && draft.scope === scope && draft.target === skill.folder;
            const active = menu?.kind === "skill" && menu.id === skill.id;
            const RemoveIcon = scope === "always" ? Minus : Trash2;
            const targets = scope === "library" && !rootOnly ? destinations.map((target) => ({
              ...target,
              existing: byId.get(skillKey(project, target.scope, skill.folder)),
            })) : [];
            const detail = skill.error || (showDescriptions ? skill.description : "");
            return (
              <div
                id={sid(`skill-${key}`)}
                key={skill.id}
                data-skill-drop={skill.hasSkillFile ? undefined : scope}
                data-skill-folder={skill.hasSkillFile ? undefined : skill.folder}
                onContextMenu={rootOnly ? undefined : (event) => openMenu(event, { kind: "skill", id: skill.id })}
                className={cn(
                  "group flex items-center gap-2 py-0.5 pr-2 pl-3 hover:bg-zinc-900/70",
                  detail && !renaming ? "min-h-(--skills-row-height)" : "min-h-[calc(var(--skills-row-height)-1.33rem)]",
                  active && "bg-zinc-800/70",
                  drop === sid(`skill-${key}`) && dropHighlight,
                )}
              >
                {!skill.hasSkillFile && <Folder id={sid(`skill-empty-folder-${key}`)} size={14} className="shrink-0 text-zinc-400" />}
                {skill.hasSkillFile && !rootOnly && scope !== "library" && <button
                  id={sid(`skill-toggle-${key}`)}
                  type="button"
                  aria-pressed={skill.enabled}
                  aria-label={skill.enabled ? `Stop listing ${label} for the agent` : `List ${label} for the agent`}
                  title={skill.enabled ? "Listed for the agent with each message" : "Not listed for the agent"}
                  onClick={() => useSkills.getState().setEnabled(skill, !skill.enabled)}
                  className={cn(
                    "flex size-3.5 shrink-0 items-center justify-center rounded border",
                    skill.enabled ? "border-sky-500 bg-sky-600 text-white" : "border-zinc-600 text-transparent hover:border-zinc-400",
                  )}
                >
                  <Check id={sid(`skill-toggle-icon-${key}`)} size={10} strokeWidth={3} />
                </button>}
                {renaming ? nameInput(`skill-rename-${key}`) : (
                  <button
                    id={sid(`skill-select-${key}`)}
                    type="button"
                    title={skill.hasSkillFile && !rootOnly ? `${skill.error ? "" : "Drag into chat to mention. "}Drag into a folder to move${scope === "library" ? " or into a project section to copy" : ""} — ${skill.path}` : skill.path}
                    disabled={!skill.hasSkillFile}
                    {...(skill.hasSkillFile && !rootOnly && skillDrag(skill))}
                    onClick={() => openSkill(scope, skill.folder)}
                    className="min-w-0 flex-1 cursor-pointer rounded text-left focus-visible:outline-1 focus-visible:outline-sky-500 disabled:cursor-default"
                  >
                    <span id={sid(`skill-heading-${key}`)} className="flex items-center gap-1">
                      <span id={sid(`skill-name-${key}`)} className={cn("truncate text-(length:--skills-header-size) leading-[1.4]", scope === "library" || skillIsSent(skill) ? "text-zinc-200" : "text-zinc-500")}>
                        {label}
                      </span>
                      {targets.map(({ scope: to, badge, color, existing }) => existing?.hasSkillFile && (
                        <span
                          id={sid(`skill-badge-${to}-${key}`)}
                          key={to}
                          title={SCOPE_TITLE[to]}
                          role="img"
                          aria-label={SCOPE_TITLE[to]}
                          className={cn("flex size-4 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold leading-none", color)}
                        >
                          {badge}
                        </span>
                      ))}
                    </span>
                    {detail ? (
                      <span
                        id={sid(`skill-description-${key}`)}
                        className={cn("block truncate text-(length:--skills-description-size) leading-[1.4]", skill.error ? "text-amber-300/80" : "text-zinc-500")}
                        title={detail}
                      >
                        {detail}
                      </span>
                    ) : null}
                  </button>
                )}
                {!rootOnly && <span id={sid(`skill-actions-${key}`)} className="flex shrink-0 gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                  {targets.map(({ scope: to, Icon, existing }) => (
                    <RowButton
                      key={to}
                      id={sid(`skill-add-${to}-${key}`)}
                      label={`Add to ${SCOPE_TITLE[to]}`}
                      disabled={copying || !skill.hasSkillFile || !!existing || isRootSkill(to) || (to === "project" && !project)}
                      onClick={() => void copySkills([skill], to)}
                    >
                      <Icon id={sid(`skill-add-${to}-icon-${key}`)} size={13} />
                    </RowButton>
                  ))}
                  <RowButton id={sid(`skill-rename-button-${key}`)} label="Rename folder" onClick={() => startRename(skill)}>
                    <TextCursorInput id={sid(`skill-rename-icon-${key}`)} size={12} />
                  </RowButton>
                  <RowButton
                    id={sid(`skill-delete-${key}`)}
                    label={scope === "always" ? "Remove from Every project" : "Delete skill"}
                    onClick={() => setPending(skill)}
                    danger={scope !== "always"}
                  >
                    <RemoveIcon id={sid(`skill-delete-icon-${key}`)} size={12} />
                  </RowButton>
                </span>}
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <div id={sid("skills-panel")} data-skills-panel="" data-text-find="" className="relative flex min-h-0 flex-1 flex-col select-none">
      <div id={sid("skills-header")} className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id={sid("skills-title")} className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Skills
        </span>
        <button
          id={sid("skills-market")}
          type="button"
          title="Browse the marketplace or import local skills"
          aria-label="Browse the marketplace or import local skills"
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
          aria-label="Search skills by name, folder or description"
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
      <div id={sid("skills-view-options")} className="flex shrink-0 flex-wrap items-center gap-x-2 px-3 pt-2 pb-3 text-xs text-zinc-400">
        <label id={sid("skills-user-created-label")} className="flex cursor-pointer items-center gap-1.5 hover:text-zinc-200">
          <input
            id={sid("skills-user-created-only")}
            type="checkbox"
            checked={userCreatedOnly}
            onChange={(event) => setUserCreatedOnly(event.target.checked)}
            className="size-3.5 accent-sky-600"
          />
          User-created only
        </label>
        <label id={sid("skills-show-descriptions-label")} className="ml-auto flex cursor-pointer items-center gap-1.5 hover:text-zinc-200">
          <input
            id={sid("skills-show-descriptions")}
            type="checkbox"
            checked={showDescriptions}
            onChange={(event) => setShowDescriptions(event.target.checked)}
            className="size-3.5 accent-sky-600"
          />
          Show descriptions
        </label>
      </div>
      {copying || notice || loadError ? (
        <p id={sid("skills-notice")} role="status" className="shrink-0 px-3 pb-2 text-xs break-words text-amber-300">
          {copying ? "Copying skills..." : notice ?? loadError}
        </p>
      ) : null}

      {dragScope === "library" && (
        <div id={sid("skills-drop-targets")} className="absolute inset-x-0 top-0 z-10 flex gap-1 bg-zinc-950 px-2 py-1 text-xs">
          {(["project", "always"] as const).map(scope => !isRootSkill(scope) && (scope === "always" || project) && (
            <div id={sid(`skills-drop-${scope}`)} key={scope} data-skill-drop={scope}
              className={cn("flex-1 rounded border border-dashed border-sky-700 p-2 text-center text-sky-200", drop === sid(`skills-${scope}`) && "bg-sky-900")}>
              Copy to {SCOPE_TITLE[scope]}
            </div>
          ))}
        </div>
      )}
      <div id={sid("skills-list")} ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-2">
        {project ? (
          renderSection("project")
        ) : (
          <p id={sid("skills-no-project")} className="px-3 pb-3 text-xs text-zinc-500">
            Open a project to keep skills in its .ce-ade/skills folder.
          </p>
        )}
        {renderSection("always")}
        {renderSection("library")}
        {!userCreatedOnly && pluginItems.map(({current},i)=>current.selected.length ? (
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
          skills={entries}
          sid={sid}
          onClose={() => setMarket(false)}
        />
      ) : null}
      <ActionConfirmDialog
        id={sid("skills-delete-dialog")}
        title={removing ? "Remove from Every project" : "Delete skill"}
        copy={!pending ? "" : removing
          ? moveToLibrary
            ? `Remove "${pending.folder}" from Every project and move it to the Library?`
            : `Remove "${pending.folder}" from Every project? This copy goes to the Recycle Bin. The Library stays unchanged.`
          : `Move the "${pending.folder}" skill and all of its files to the Recycle Bin?`}
        confirmLabel={removing ? "Remove" : "Delete"}
        confirmTone={removing ? "primary" : "destructive"}
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

function SkillGroupToggle({ id, label, skills }: { id: string; label: string; skills: Skill[] }) {
  const checked = skillGroupChecked(skills);
  const action = `${checked ? "Disable" : "Enable"} all skills in ${label}`;
  const Icon = checked === "mixed" ? Minus : Check;
  return (
    <button
      id={id}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={action}
      title={`${action} (including hidden skills)`}
      disabled={!skills.length}
      onClick={(event) => {
        // The checkbox must not expand or collapse its parent summary.
        event.preventDefault();
        event.stopPropagation();
        useSkills.getState().setEnabled(skills, !checked);
      }}
      className={cn(
        "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border focus-visible:outline-sky-500 disabled:cursor-default disabled:opacity-40",
        checked ? "border-sky-500 bg-sky-600 text-white" : "border-zinc-600 text-transparent hover:border-zinc-400",
      )}
    >
      <Icon id={`${id}-icon`} size={10} strokeWidth={3} />
    </button>
  );
}

function RenameInput({ id, value, onChange, onSubmit, onCancel }: { id: string; value: string; onChange: (value: string) => void; onSubmit: () => void; onCancel: () => void }) {
  return (
    <input
      id={id}
      autoFocus
      value={value}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.value)}
      placeholder="Skill name"
      onFocus={(event) => event.target.select()}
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

function RowButton({ id, label, onClick, children, danger, disabled }: { id: string; label: string; onClick: () => void; children: ReactNode; danger?: boolean; disabled?: boolean }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(actionClass, "disabled:cursor-default disabled:opacity-40", danger && "hover:text-red-300")}
    >
      {children}
    </button>
  );
}
