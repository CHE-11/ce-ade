import { Check, ChevronRight, Copy, ExternalLink, Folder, Minus, Plus, RefreshCw, Search, Store, TextCursorInput, ToggleLeft, ToggleRight, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { SkillMarketDialog } from "./SkillMarketDialog";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { cn } from "../../../lib/cn";
import { skillGroupChecked, skillTree, type SkillNode } from "../../../lib/skill-tree";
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
import { deleteProjectPath, renameProjectPath } from "../../../lib/workbench-client";

type Draft =
  | { mode: "skill"; scope: SkillScope; value: string }
  | { mode: "rename"; scope: SkillScope; target: string; value: string };

type MenuTarget = { kind: "section"; scope: SkillScope } | { kind: "skill"; id: string };
type Menu = MenuTarget & { x: number; y: number };

const SCOPE_TITLE: Record<SkillScope, string> = { project: "This project", always: "Every project" };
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

export function SkillsPanel({ project, instance }: { project: string | null; instance?: string }) {
  const sid = useCallback((id: string) => (instance ? `${instance}-${id}` : id), [instance]);
  const ready = useSkills((state) => state.ready);
  const roots = useSkills((state) => state.roots);
  const skills = useSkills((state) => state.skills);
  const pluginItems = usePlugins((state) => state.items);
  const loadError = useSkills((state) => state.error);
  const loading = useSkills((state) => state.loading);
  const [searchQuery, setSearchQuery] = useState("");
  const [userCreatedOnly, setUserCreatedOnly] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<Skill | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [market, setMarket] = useState(false);
  const [openingProject, setOpeningProject] = useState(false);
  const closeMenu = useCallback(() => setMenu(null), []);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    useSkills.getState().setProject(project);
  }, [project, ready]);

  useEffect(() => {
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
    const relative = `${folder}/${SKILL_FILE}`;
    if (scope === "project") useEditor.getState().openFile(`${PROJECT_SKILLS_DIR}/${relative}`, { preview: false });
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

  const run = async (work: () => Promise<void>) => {
    try {
      await work();
      setNotice(null);
    } catch (caught) {
      setNotice(messageOf(caught));
    }
  };

  const openSkillsProject = async () => {
    if (!roots || openingProject) return;
    setOpeningProject(true);
    try {
      const skillsProject = await useProjects.getState().ensure(roots.always);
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
        openSkill(current.scope, folder);
        return;
      }
      const { scope, target } = current;
      const renamed = target.slice(0, target.lastIndexOf("/") + 1) + value;
      if (renamed === target) return;
      const problem = nameError(value);
      if (problem) throw new Error(problem);
      const from = skillFileTarget(roots, project, scope, target);
      const to = skillFileTarget(roots, project, scope, renamed);
      await renameProjectPath(from.base, from.path, to.path);
      retargetTabs(scope, target, renamed);
      useSkills.getState().carryDisabled(skillKey(project, scope, target), skillKey(project, scope, renamed));
      await refresh();
    });
  };

  const confirmDelete = async () => {
    if (!pending || !roots) return;
    const { scope, folder } = pending;
    setPending(null);
    await run(async () => {
      closeTabs(scope, folder);
      const target = skillFileTarget(roots, project, scope, folder);
      await deleteProjectPath(target.base, target.path);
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

  const rootOf = (scope: SkillScope) => (scope === "always" ? roots?.always : roots?.project) ?? null;

  const copyText = (text: string) => void run(() => navigator.clipboard.writeText(text));

  const reveal = (path: string) => void run(() => revealInExplorer(path));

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

    const skill = skills.find((item) => item.id === menu.id);
    if (!skill) return null;
    return (
      <ContextMenu id={sid("skills-menu")} {...common}>
        <ContextMenuItem
          id={sid("skills-menu-toggle")}
          icon={skill.enabled ? <ToggleLeft /> : <ToggleRight />}
          label={skill.enabled ? "Stop listing for the agent" : "List for the agent"}
          onClick={pick(() => useSkills.getState().setEnabled(skill, !skill.enabled))}
        />
        <ContextMenuItem id={sid("skills-menu-rename")} icon={<TextCursorInput />} label="Rename folder…" onClick={pick(() => startRename(skill))} />
        <ContextMenuItem id={sid("skills-menu-delete")} icon={<Trash2 />} label="Delete skill" danger onClick={pick(() => setPending(skill))} />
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
  const renderSection = (scope: SkillScope) => {
    const list = skills.filter((skill) => skill.scope === scope);
    const matchingSkills = new Set(list.filter((skill) => {
      if (userCreatedOnly && !skill.userCreated) return false;
      const name = skill.name.trim() || skill.folder;
      return name.toLowerCase().includes(searchTerm) || skill.folder.toLowerCase().includes(searchTerm) || skill.description.toLowerCase().includes(searchTerm);
    }));
    const root = scope === "always" ? roots?.always : roots?.project;
    const folderMissing = !root || (scope === "project" && list.length === 0);
    const revealTitle = !root ? "Skills are still loading." : folderMissing ? "The folder is created with the first skill." : root;
    const creating = draft?.mode === "skill" && draft.scope === scope;
    return (
      <section
        id={sid(`skills-${scope}`)}
        onContextMenu={(event) => openMenu(event, { kind: "section", scope })}
        className="pb-2"
      >
        <div id={sid(`skills-${scope}-header`)} className={cn("flex h-6 items-center gap-1 px-3", menu?.kind === "section" && menu.scope === scope && "bg-zinc-800/70")}>
          {scope === "always" && <SkillGroupToggle id={sid("skills-always-toggle")} label={SCOPE_TITLE[scope]} skills={list} />}
          <span id={sid(`skills-${scope}-title`)} className="min-w-0 flex-1 truncate text-[10px] font-semibold tracking-wide text-zinc-500 uppercase" title={root ?? undefined}>
            {SCOPE_TITLE[scope]}
          </span>
          {scope === "always" ? (
            <button
              id={sid("skills-open-as-project")}
              type="button"
              title="Open the shared skills folder as one project"
              disabled={!roots || openingProject}
              onClick={() => void openSkillsProject()}
              className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
            >
              Open as Project
            </button>
          ) : null}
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
        {creating ? (
          <div id={sid(`skills-new-skill-${scope}-row`)} className="flex px-3 py-1">
            {nameInput(`skills-new-skill-${scope}`)}
          </div>
        ) : null}
        {matchingSkills.size === 0 && !creating ? (
          <p id={sid(`skills-${scope}-empty`)} className="px-3 py-1 text-xs text-zinc-600">
            {searchTerm || userCreatedOnly ? "No matching skills." : scope === "project" ? "No skills in .ce-ade/skills yet. Use the store button to add one." : "No skills in the settings folder yet. Use the store button to add one."}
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
                  className="flex cursor-pointer list-none items-center gap-1.5 py-1 pl-3 pr-2 text-[13px] text-zinc-300 hover:bg-zinc-900/70 focus-visible:outline-sky-500"
                  title={node.path}
                >
                  <ChevronRight id={sid(`${id}-arrow`)} size={13} className="shrink-0 text-zinc-500" />
                  <SkillGroupToggle id={sid(`${id}-toggle`)} label={node.path} skills={node.skills} />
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
          return (
            <div
              id={sid(`skill-${key}`)}
              key={skill.id}
              onContextMenu={(event) => openMenu(event, { kind: "skill", id: skill.id })}
              className={cn("group flex items-start gap-2 py-1.5 pr-2 pl-3 hover:bg-zinc-900/70", active && "bg-zinc-800/70")}
            >
              <button
                id={sid(`skill-toggle-${key}`)}
                type="button"
                aria-pressed={skill.enabled}
                aria-label={skill.enabled ? `Stop listing ${label} for the agent` : `List ${label} for the agent`}
                title={skill.enabled ? "Listed for the agent with each message" : "Not listed for the agent"}
                onClick={() => useSkills.getState().setEnabled(skill, !skill.enabled)}
                className={cn(
                  "mt-1.5 flex size-3.5 shrink-0 items-center justify-center rounded border",
                  skill.enabled ? "border-sky-500 bg-sky-600 text-white" : "border-zinc-600 text-transparent hover:border-zinc-400",
                )}
              >
                <Check id={sid(`skill-toggle-icon-${key}`)} size={10} strokeWidth={3} />
              </button>
              {renaming ? nameInput(`skill-rename-${key}`) : (
                <button
                  id={sid(`skill-select-${key}`)}
                  type="button"
                  title={skill.path}
                  disabled={!skill.hasSkillFile}
                  onClick={() => openSkill(scope, skill.folder)}
                  className="min-w-0 flex-1 cursor-pointer rounded text-left focus-visible:outline-1 focus-visible:outline-sky-500 disabled:cursor-default"
                >
                  <span id={sid(`skill-name-${key}`)} className={cn("block truncate text-[13px] leading-[18px]", skillIsSent(skill) ? "text-zinc-200" : "text-zinc-500")}>
                    {label}
                  </span>
                  {skill.error || skill.description ? (
                    <span
                      id={sid(`skill-description-${key}`)}
                      className={cn("block truncate text-[11px]", skill.error ? "text-amber-300/80" : "text-zinc-500")}
                      title={skill.error ?? skill.description}
                    >
                      {skill.error ?? skill.description}
                    </span>
                  ) : null}
                </button>
              )}
              <span id={sid(`skill-actions-${key}`)} className="flex shrink-0 gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                <RowButton id={sid(`skill-rename-button-${key}`)} label="Rename folder" onClick={() => startRename(skill)}>
                  <TextCursorInput id={sid(`skill-rename-icon-${key}`)} size={12} />
                </RowButton>
                <RowButton id={sid(`skill-delete-${key}`)} label="Delete skill" onClick={() => setPending(skill)} danger>
                  <Trash2 id={sid(`skill-delete-icon-${key}`)} size={12} />
                </RowButton>
              </span>
            </div>
          );
        })}
      </section>
    );
  };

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
      <label id={sid("skills-user-created-label")} className="flex w-fit shrink-0 cursor-pointer items-center gap-1.5 px-3 py-1 text-xs text-zinc-400 hover:text-zinc-200">
        <input
          id={sid("skills-user-created-only")}
          type="checkbox"
          checked={userCreatedOnly}
          onChange={(event) => setUserCreatedOnly(event.target.checked)}
          className="size-3.5 accent-sky-600"
        />
        User-created only
      </label>
      {notice || loadError ? (
        <p id={sid("skills-notice")} className="shrink-0 px-3 pb-2 text-xs text-amber-300">
          {notice ?? loadError}
        </p>
      ) : null}

      <div id={sid("skills-list")} className="min-h-0 flex-1 overflow-y-auto py-2">
        {project ? (
          renderSection("project")
        ) : (
          <p id={sid("skills-no-project")} className="px-3 pb-3 text-xs text-zinc-500">
            Open a project to keep skills in its .ce-ade/skills folder.
          </p>
        )}
        {renderSection("always")}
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
          skills={skills}
          sid={sid}
          onClose={() => setMarket(false)}
        />
      ) : null}
      <ActionConfirmDialog
        id={sid("skills-delete-dialog")}
        title="Delete skill"
        copy={pending ? `Move the "${pending.folder}" skill and all of its files to the Recycle Bin?` : ""}
        confirmLabel="Delete"
        confirmTone="destructive"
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
