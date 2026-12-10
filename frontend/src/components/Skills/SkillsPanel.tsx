import { Check, ChevronLeft, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { SKILL_LIMITS, skillIsSent, useSkills, type Skill, type SkillScope } from "../../lib/stores/skills";

const fieldClass = "w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-600";

function skillLabel(skill: Skill) {
  return skill.name.trim() || "Untitled skill";
}

export function SkillsPanel({ project, instance }: { project: string | null; instance?: string }) {
  const ready = useSkills((state) => state.ready);
  const always = useSkills((state) => state.always);
  const projectSkills = useSkills((state) => state.projectSkills);

  useEffect(() => {
    useSkills.getState().setProject(project);
  }, [project, ready]);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [focusName, setFocusName] = useState(false);
  const editingSkill = [...projectSkills, ...always].find((skill) => skill.id === editing) ?? null;
  const editingScope: SkillScope | null = editingSkill ? (projectSkills.some((skill) => skill.id === editingSkill.id) ? "project" : "always") : null;

  useEffect(() => {
    if (editing && !editingSkill) setEditing(null);
  }, [editing, editingSkill]);

  const create = (scope: SkillScope) => {
    const id = useSkills.getState().create(scope);
    if (!id) {
      setNotice(`This list holds ${SKILL_LIMITS.count} skills. Remove one to add another.`);
      return;
    }
    setNotice(null);
    setEditing(id);
    setFocusName(true);
  };

  if (editingSkill && editingScope) {
    return (
      <SkillEditor
        skill={editingSkill}
        scope={editingScope}
        project={project}
        instance={instance}
        focusName={focusName}
        onFocused={() => setFocusName(false)}
        onBack={() => setEditing(null)}
        onRemove={() => {
          useSkills.getState().remove(editingSkill.id);
          setEditing(null);
        }}
      />
    );
  }

  const sent = [...projectSkills, ...always].filter(skillIsSent).length;
  const none = projectSkills.length === 0 && always.length === 0;

  return (
    <div id="skills-panel" className="flex min-h-0 flex-1 flex-col">
      <div id="skills-header" className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id="skills-title" className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Skills
        </span>
        <button
          id="skills-new"
          type="button"
          title={project ? "New skill for this project" : "New skill for every project"}
          aria-label="New skill"
          onClick={() => create(project ? "project" : "always")}
          className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <Plus id="skills-new-icon" size={14} />
        </button>
      </div>
      {notice ? (
        <p id="skills-notice" className="shrink-0 px-3 pb-2 text-xs text-amber-300">
          {notice}
        </p>
      ) : null}
      {none ? null : (
        <p id="skills-hint" className="shrink-0 px-3 pb-2 text-[11px] leading-4 text-zinc-500">
          {sent > 0 ? `${sent} ${sent === 1 ? "skill is" : "skills are"} sent with each agent message.` : "Turn a skill on to send it with each agent message."}
        </p>
      )}
      <div id="skills-list" className="min-h-0 flex-1 overflow-y-auto pb-2">
        {project ? (
          <SkillSection
            id="skills-project"
            title="This project"
            empty={none ? "" : "No skills for this project yet."}
            skills={projectSkills}
            onOpen={setEditing}
          />
        ) : (
          <p id="skills-no-project" className="px-3 pb-3 text-xs text-zinc-500">
            Open a project to keep skills with that folder.
          </p>
        )}
        <SkillSection id="skills-always" title="Every project" empty={none ? "" : "No skills for every project yet."} skills={always} onOpen={setEditing} />
        {none ? (
          <div id="skills-empty" className="flex flex-col gap-2 px-3 pt-1">
            <p id="skills-empty-copy" className="text-xs leading-5 text-zinc-500">
              Skills give the agent instructions and information. A name, when to use it, and the text you want included.
            </p>
            <button
              id="skills-empty-new"
              type="button"
              onClick={() => create(project ? "project" : "always")}
              className="self-start rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
            >
              New skill
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function SkillSection({ id, title, empty, skills, onOpen }: { id: string; title: string; empty: string; skills: Skill[]; onOpen: (id: string) => void }) {
  return (
    <section id={id} className="pb-2">
      <div id={`${id}-header`} className="flex h-6 items-center px-3">
        <span id={`${id}-title`} className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
          {title}
        </span>
      </div>
      {skills.length === 0 && empty ? (
        <p id={`${id}-empty`} className="px-3 py-1 text-xs text-zinc-600">
          {empty}
        </p>
      ) : null}
      {skills.map((skill) => (
        <SkillRow key={skill.id} skill={skill} onOpen={() => onOpen(skill.id)} />
      ))}
    </section>
  );
}

function SkillRow({ skill, onOpen }: { skill: Skill; onOpen: () => void }) {
  const label = skillLabel(skill);
  const sent = skillIsSent(skill);
  return (
    <div
      id={`skill-row-${skill.id}`}
      title={skill.description.trim() || label}
      onClick={onOpen}
      className="flex w-full cursor-pointer items-start gap-2 px-3 py-1.5 text-left hover:bg-zinc-900/70"
    >
      <button
        id={`skill-toggle-${skill.id}`}
        type="button"
        aria-pressed={skill.enabled}
        aria-label={skill.enabled ? `Stop sending ${label}` : `Send ${label} to the agent`}
        title={skill.enabled ? "Sent with each agent message" : "Not sent"}
        onClick={(event) => {
          event.stopPropagation();
          useSkills.getState().update(skill.id, { enabled: !skill.enabled });
        }}
        className={cn("mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded border", skill.enabled ? "border-sky-500 bg-sky-600 text-white" : "border-zinc-600 text-transparent hover:border-zinc-400")}
      >
        <Check id={`skill-toggle-icon-${skill.id}`} size={10} strokeWidth={3} />
      </button>
      <span id={`skill-copy-${skill.id}`} className="min-w-0 flex-1">
        <span id={`skill-name-${skill.id}`} className={cn("block truncate text-xs", sent ? "text-zinc-200" : "text-zinc-500")}>
          {label}
        </span>
        {skill.description.trim() ? (
          <span id={`skill-description-${skill.id}`} className="block truncate text-[11px] text-zinc-500">
            {skill.description.trim()}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function fieldId(instance: string | undefined, id: string) {
  return instance ? `${instance}-${id}` : id;
}

function SkillEditor({
  skill,
  scope,
  project,
  instance,
  focusName,
  onFocused,
  onBack,
  onRemove,
}: {
  skill: Skill;
  scope: SkillScope;
  project: string | null;
  instance?: string;
  focusName: boolean;
  onFocused: () => void;
  onBack: () => void;
  onRemove: () => void;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  const onFocusedRef = useRef(onFocused);
  const [confirming, setConfirming] = useState(false);
  const [scopeNotice, setScopeNotice] = useState<string | null>(null);
  const sent = skillIsSent(skill);
  const label = skillLabel(skill);
  onFocusedRef.current = onFocused;

  useEffect(() => {
    setConfirming(false);
    setScopeNotice(null);
  }, [skill.id]);

  useEffect(() => {
    if (!focusName) return;
    nameRef.current?.focus();
    onFocusedRef.current();
  }, [focusName]);

  const update = (patch: { name?: string; description?: string; body?: string; enabled?: boolean; scope?: SkillScope }) => {
    setConfirming(false);
    if (patch.scope && patch.scope !== scope) {
      const state = useSkills.getState();
      const destination = patch.scope === "always" ? state.always : state.projectSkills;
      if (destination.length >= SKILL_LIMITS.count) {
        setScopeNotice(`That list holds ${SKILL_LIMITS.count} skills. Remove one there first.`);
        return;
      }
    }
    setScopeNotice(null);
    useSkills.getState().update(skill.id, patch);
  };

  return (
    <div id="skills-editor" className="flex min-h-0 flex-1 flex-col">
      <div id="skills-editor-header" className="flex h-8 shrink-0 items-center gap-1 px-2">
        <button
          id="skills-back"
          type="button"
          aria-label="Back to skills"
          title="Back to skills"
          onClick={onBack}
          className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <ChevronLeft id="skills-back-icon" size={15} />
        </button>
        <span id="skills-editor-title" className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          {label}
        </span>
      </div>
      <div id="skills-editor-body" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3">
        <button
          id="skills-enabled"
          type="button"
          aria-pressed={skill.enabled}
          onClick={() => update({ enabled: !skill.enabled })}
          className="flex items-center gap-2 self-start rounded py-0.5 text-xs text-zinc-300 hover:text-zinc-100"
        >
          <span
            id="skills-enabled-box"
            className={cn("flex size-3.5 items-center justify-center rounded border", skill.enabled ? "border-sky-500 bg-sky-600 text-white" : "border-zinc-600 text-transparent")}
          >
            <Check id="skills-enabled-icon" size={10} strokeWidth={3} />
          </span>
          <span id="skills-enabled-label">{sent ? "Sent with each message" : skill.enabled ? "Add text to send this" : "Not sent"}</span>
        </button>
        <label id={fieldId(instance, "skills-name-label")} htmlFor={fieldId(instance, "skills-name")} className="flex flex-col gap-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
          Name
          <input
            id={fieldId(instance, "skills-name")}
            ref={nameRef}
            value={skill.name}
            maxLength={SKILL_LIMITS.name}
            placeholder="Commit style"
            onChange={(event) => update({ name: event.target.value })}
            className={fieldClass}
          />
        </label>
        <label id={fieldId(instance, "skills-description-label")} htmlFor={fieldId(instance, "skills-description")} className="flex flex-col gap-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
          When to use it
          <input
            id={fieldId(instance, "skills-description")}
            value={skill.description}
            maxLength={SKILL_LIMITS.description}
            placeholder="Writing commit messages in this repo"
            onChange={(event) => update({ description: event.target.value })}
            className={fieldClass}
          />
        </label>
        <label id={fieldId(instance, "skills-body-label")} htmlFor={fieldId(instance, "skills-body")} className="flex min-h-40 flex-1 flex-col gap-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
          Information
          <textarea
            id={fieldId(instance, "skills-body")}
            value={skill.body}
            maxLength={SKILL_LIMITS.body}
            placeholder="Instructions, facts, and conventions the agent should follow."
            onChange={(event) => update({ body: event.target.value })}
            className={cn(fieldClass, "min-h-32 flex-1 resize-none leading-5")}
          />
        </label>
        <div id="skills-scope" className="flex flex-col gap-1">
          <span id="skills-scope-label" className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
            Where it applies
          </span>
          <div id="skills-scope-choices" className="flex overflow-hidden rounded border border-zinc-800">
            <button
              id="skills-scope-project"
              type="button"
              aria-pressed={scope === "project"}
              disabled={!project}
              title={project ? "Send only while this project is open" : "Open a project to keep a skill with it"}
              onClick={() => update({ scope: "project" })}
              className={cn("h-7 flex-1 text-[11px]", scope === "project" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900", !project && "cursor-not-allowed opacity-40")}
            >
              This project
            </button>
            <button
              id="skills-scope-always"
              type="button"
              aria-pressed={scope === "always"}
              title="Send in every project on this computer"
              onClick={() => update({ scope: "always" })}
              className={cn("h-7 flex-1 border-l border-zinc-800 text-[11px]", scope === "always" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900")}
            >
              Every project
            </button>
          </div>
          <p id="skills-scope-hint" className={cn("text-[11px] leading-4", scopeNotice ? "text-amber-300" : "text-zinc-500")}>
            {scopeNotice ?? (scope === "always" ? "Included for every project on this computer." : "Included only while this project is open.")}
          </p>
        </div>
        <button
          id="skills-delete"
          type="button"
          onClick={() => {
            if (!confirming) {
              setConfirming(true);
              return;
            }
            onRemove();
          }}
          className="mt-1 flex h-7 items-center gap-1.5 self-start rounded px-1 text-xs text-zinc-500 hover:bg-zinc-900 hover:text-red-300"
        >
          <Trash2 id="skills-delete-icon" size={12} />
          <span id="skills-delete-label">{confirming ? "Delete this skill?" : "Delete skill"}</span>
        </button>
      </div>
    </div>
  );
}
