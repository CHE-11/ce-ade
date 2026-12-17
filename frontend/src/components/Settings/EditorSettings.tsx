import { foldCommands, visibleLevels } from "../../lib/fold-level";
import { memo, type ReactNode } from "react";
import { useActiveProject } from "@/lib/stores/projects";
import { projectKey } from "@/lib/paths";
import { CompletionModelSelector } from "./CompletionModelSelector";
import type { EditorAutoSave, EditorCursorStyle, EditorLineNumbers, EditorSettings as EditorSettingsData, EditorWhitespace } from "../../../../types/git";
import { tagRenameEnabled, toggleTagRename } from "../../lib/monaco/tag-pairs";
import { DEFAULT_EDITOR_FONT } from "../../lib/monaco/options";
import { NumberInput } from "../NumberInput";
import { LanguageServersSection } from "./LanguageServersSection";
import { ChangedMark, useChangedClass } from "./setting-changed";
import { cn } from "../../lib/cn";

type EditorSettingsProps = {
  busy: boolean;
  value: EditorSettingsData;
  error: string | null;
  onChange: (patch: Partial<EditorSettingsData>) => void;
  onReset: () => void;
  onSubmit: () => void;
};

const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const labelClass = "mb-1 flex items-center text-xs text-zinc-400";

function cnLabel(changed: string) {
  return ["flex cursor-pointer items-center gap-2 text-sm text-zinc-200", changed].filter(Boolean).join(" ");
}

function Section({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={id} className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
      <h3 id={`${id}-heading`} className="flex items-center text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
        <ChangedMark id={id} />
        {title}
      </h3>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-xs leading-5 text-zinc-500">
          {hint}
        </p>
      ) : null}
      <div id={`${id}-body`} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {children}
      </div>
    </section>
  );
}

function Toggle({ id, label, checked, disabled, onChange }: { id: string; label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  const markId = `${id}-label`;
  return (
    <label id={markId} htmlFor={id} className={cnLabel(useChangedClass(markId))}>
      <ChangedMark id={markId} />
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="size-4 accent-sky-500" />
      {label}
    </label>
  );
}

function NumberField({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  disabled,
  hint,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled: boolean;
  hint?: string;
  onChange: (value: number) => void;
}) {
  const fieldId = `${id}-field`;
  return (
    <div id={fieldId} className={useChangedClass(fieldId)}>
      <label id={`${id}-label`} htmlFor={id} className={labelClass}>
        <ChangedMark id={fieldId} />
        {label}
      </label>
      <NumberInput id={id} value={value} min={min} max={max} step={step} disabled={disabled} onChange={onChange} className={inputClass} />
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-[11px] text-zinc-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function SelectField<T extends string>({
  id,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: T;
  options: { value: T; label: string }[];
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  const fieldId = `${id}-field`;
  return (
    <div id={fieldId} className={useChangedClass(fieldId)}>
      <label id={`${id}-label`} htmlFor={id} className={labelClass}>
        <ChangedMark id={fieldId} />
        {label}
      </label>
      <select id={id} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as T)} className={inputClass}>
        {options.map((option) => (
          <option id={`${id}-${option.value}`} key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function CompletionSettings({ value, busy, onChange }: Pick<EditorSettingsProps, "value" | "busy" | "onChange">) {
  const project = useActiveProject();
  const root = projectKey(project?.path ?? "");
  const enabled = !!root && value.completionProjects.includes(root);
  return (
    <Section id="editor-settings-completion" title="Inline AI completion"
      hint="Vercel AI Gateway receives the filename and current-file context only. Automatic insertions use up to 5,000 characters and 64–128 tokens within your limit. The delay shortens during pauses and after punctuation. Alt+\ requests a broader edit immediately with up to 32,000 characters and your full token limit. Only manual requests may retry once. Charges may apply. Tab jumps to a distant edit or accepts a nearby one. Ctrl+Right accepts a word and Escape dismisses.">
      <div id="completion-project-field" className="sm:col-span-2">
        <Toggle id="completion-project" label="Enable for this project" disabled={busy || !root} checked={enabled}
          onChange={checked => onChange({ completionProjects: checked ? [...value.completionProjects, root] : value.completionProjects.filter(path => path !== root) })} />
        <p id="completion-root" className="mt-1 break-all text-xs text-zinc-400">{project?.path ?? "Select a project to enable suggestions."}</p>
      </div>
      <div id="completion-model-field" className="sm:col-span-2">
        <label id="completion-model-label" htmlFor="completion-model" className={labelClass}>Completion model for enabled projects</label>
        <CompletionModelSelector id="completion-model" value={value.completionModel} disabled={busy}
          onChange={completionModel => onChange({ completionModel })} />
      </div>
      <NumberField id="completion-delay" label="Maximum typing delay (ms)" min={100} max={3000} step={50} disabled={busy} value={value.completionDelay} onChange={completionDelay => onChange({ completionDelay })} />
      <NumberField id="completion-tokens" label="Maximum output tokens" min={16} max={1024} disabled={busy} value={value.completionTokens} onChange={completionTokens => onChange({ completionTokens })} />
      <Toggle id="completion-multiline" label="Multiline suggestions" disabled={busy} checked={value.completionMultiline} onChange={completionMultiline => onChange({ completionMultiline })} />
      <div id="completion-always-ignore-field" className={cn("sm:col-span-2", useChangedClass("completion-always-ignore-field"))}>
        <label id="completion-always-ignore-label" htmlFor="completion-always-ignore" className={labelClass}>
          <ChangedMark id="completion-always-ignore-field" />Always ignore
        </label>
        <textarea id="completion-always-ignore" rows={3} spellCheck={false} disabled={busy}
          aria-describedby="completion-always-ignore-hint" placeholder={".env*\n**/generated/**"}
          value={value.completionAlwaysIgnore}
          onChange={event => onChange({ completionAlwaysIgnore: event.target.value })}
          className={cn(inputClass, "h-auto min-h-20 resize-y py-2 font-mono text-xs leading-5")} />
        <p id="completion-always-ignore-hint" className="mt-1 text-xs text-zinc-400">
          One gitignore-style glob per line, relative to each project root. These exclusions apply across all projects and override exceptions in .ce-ade/ignore/suggestion.ignore.
        </p>
      </div>
    </Section>
  );
}

export const EditorSettings = memo(function EditorSettings({ busy, value, error, onChange, onReset, onSubmit }: EditorSettingsProps) {
  return (
    <form
      id="settings-panel-editor"
      role="tabpanel"
      aria-labelledby="settings-tab-editor"
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <p id="editor-settings-intro" className="text-sm text-zinc-300">
        These settings are kept in ce-ade.json as you change them, so a shared settings folder carries them to other computers.
      </p>

      <Section id="editor-settings-text" title="Text">
        <div id="editor-settings-font-field" className={`sm:col-span-2 ${useChangedClass("editor-settings-font-field")}`}>
          <label id="editor-settings-font-label" htmlFor="editor-settings-font" className={labelClass}>
            <ChangedMark id="editor-settings-font-field" />
            Font family
          </label>
          <input
            id="editor-settings-font"
            value={value.fontFamily}
            disabled={busy}
            spellCheck={false}
            placeholder={DEFAULT_EDITOR_FONT}
            onChange={(event) => onChange({ fontFamily: event.target.value })}
            className={`${inputClass} font-mono text-xs`}
          />
          <p id="editor-settings-font-hint" className="mt-1 text-[11px] text-zinc-500">
            A CSS font list. Leave blank for the default monospace fonts.
          </p>
        </div>
        <NumberField
          id="editor-settings-font-size"
          label="Font size"
          value={value.fontSize}
          min={8}
          max={40}
          disabled={busy}
          hint="Pixels. The status bar zoom scales this."
          onChange={(fontSize) => onChange({ fontSize })}
        />
        <NumberField
          id="editor-settings-line-height"
          label="Line height"
          value={value.lineHeight}
          min={0}
          max={80}
          disabled={busy}
          hint="Pixels. Zero uses 1.6 times the font size. The status bar zoom scales this with the font."
          onChange={(lineHeight) => onChange({ lineHeight })}
        />
        <Toggle id="editor-settings-ligatures" label="Font ligatures" checked={value.ligatures} disabled={busy} onChange={(ligatures) => onChange({ ligatures })} />
        <Toggle id="editor-settings-word-wrap" label="Wrap long lines by default" checked={value.wordWrap} disabled={busy} onChange={(wordWrap) => onChange({ wordWrap })} />
        <div id="editor-wrap-rules" className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
          {(["wrapGlobs", "noWrapGlobs"] as const).map(key => (
            <div id={`editor-${key}`} key={key}>
              <label id={`editor-${key}-label`} htmlFor={`editor-${key}-input`} className={labelClass}>
                <ChangedMark id={`editor-${key}`} />{key === "wrapGlobs" ? "Wrap" : "Don’t wrap"}
              </label>
              <textarea id={`editor-${key}-input`} rows={3} spellCheck={false} disabled={busy}
                aria-describedby="editor-wrap-hint" placeholder={key === "wrapGlobs" ? "*.md\n*.txt" : "*.ts\n*.json"}
                value={value[key]} onChange={event => onChange({ [key]: event.target.value })}
                className={cn(inputClass, "h-auto min-h-20 resize-y py-2 font-mono text-xs leading-5")} />
            </div>
          ))}
        </div>
        <p id="editor-wrap-hint" className="text-xs text-zinc-400 sm:col-span-2">
          Enter one filename glob per line. * matches any text and ? matches one character.
          Toggle word wrap moves the current extension between lists across all projects.
          Extension rules like *.md take priority. Don’t wrap wins ties.
        </p>
      </Section>

      <CompletionSettings busy={busy} value={value} onChange={onChange} />
      <Section id="editor-settings-indent" title="Indentation" hint="A file that already uses tabs or a different width keeps its own style.">
        <NumberField id="editor-settings-tab-size" label="Tab size" value={value.tabSize} min={1} max={16} disabled={busy} onChange={(tabSize) => onChange({ tabSize })} />
        <SelectField
          id="editor-settings-insert-spaces"
          label="Indent with"
          value={value.insertSpaces ? "spaces" : "tabs"}
          options={[
            { value: "spaces", label: "Spaces" },
            { value: "tabs", label: "Tabs" },
          ]}
          disabled={busy}
          onChange={(choice) => onChange({ insertSpaces: choice === "spaces" })}
        />
      </Section>

      <Section id="editor-settings-view" title="View">
        <div id="editor-settings-fold-levels" className={useChangedClass("editor-settings-fold-levels")}>
          <span id="editor-fold-title" className={labelClass}><ChangedMark id="editor-settings-fold-levels" />Status bar fold levels</span>
          <div id="editor-fold-options" className="flex flex-wrap gap-1">
            {foldCommands.map(({ level, label }) => {
              const visible = visibleLevels(value.foldLevels);
              const selected = visible.includes(level);
              return (
                <button id={`editor-fold-${level}`} key={level} type="button" title={label} aria-label={label}
                  aria-pressed={selected} disabled={busy}
                  className="size-7 rounded border border-zinc-700 text-xs text-zinc-400 hover:border-sky-500 aria-pressed:bg-sky-900 aria-pressed:text-white"
                  onClick={() => {
                    const next = selected ? visible.filter(n => n !== level) : [...visible, level].sort();
                    onChange({ foldLevels: next.length === foldCommands.length ? [] : next });
                  }}>
                  {level || "∞"}
                </button>
              );
            })}
          </div>
        </div>
        <Toggle id="editor-settings-fold-sub" label="Also fold deeper levels" checked={value.foldSubLevels} disabled={busy} onChange={(foldSubLevels) => onChange({ foldSubLevels })} />
        <SelectField<EditorLineNumbers>
          id="editor-settings-line-numbers"
          label="Line numbers"
          value={value.lineNumbers}
          options={[
            { value: "on", label: "On" },
            { value: "relative", label: "Relative" },
            { value: "off", label: "Off" },
          ]}
          disabled={busy}
          onChange={(lineNumbers) => onChange({ lineNumbers })}
        />
        <SelectField<EditorWhitespace>
          id="editor-settings-whitespace"
          label="Show whitespace"
          value={value.renderWhitespace}
          options={[
            { value: "none", label: "Never" },
            { value: "selection", label: "In the selection" },
            { value: "boundary", label: "Except single spaces" },
            { value: "trailing", label: "Trailing only" },
            { value: "all", label: "Always" },
          ]}
          disabled={busy}
          onChange={(renderWhitespace) => onChange({ renderWhitespace })}
        />
        <SelectField<EditorCursorStyle>
          id="editor-settings-cursor"
          label="Cursor"
          value={value.cursorStyle}
          options={[
            { value: "line", label: "Line" },
            { value: "block", label: "Block" },
            { value: "underline", label: "Underline" },
          ]}
          disabled={busy}
          onChange={(cursorStyle) => onChange({ cursorStyle })}
        />
        <div id="editor-settings-view-spacer" className="hidden sm:block" />
        <Toggle id="editor-settings-minimap" label="Minimap" checked={value.minimap} disabled={busy} onChange={(minimap) => onChange({ minimap })} />
        <Toggle id="editor-settings-sticky" label="Sticky scroll headers" checked={value.stickyScroll} disabled={busy} onChange={(stickyScroll) => onChange({ stickyScroll })} />
        <Toggle id="editor-settings-brackets" label="Color bracket pairs" checked={value.bracketPairs} disabled={busy} onChange={(bracketPairs) => onChange({ bracketPairs })} />
        <Toggle id="editor-settings-auto-rename-tag" label="Auto Rename Tag" checked={tagRenameEnabled(value)} disabled={busy} onChange={() => onChange(toggleTagRename(value))} />
        <div id="editor-settings-tags-field" className={useChangedClass("editor-settings-tags-field")}>
          <label id="editor-settings-tags-label" htmlFor="editor-settings-tags" className={labelClass}>
            <ChangedMark id="editor-settings-tags-field" />
            Auto Rename Tag languages
          </label>
          <input
            id="editor-settings-tags"
            value={value.autoRenameTagLanguages}
            disabled={busy}
            spellCheck={false}
            placeholder="Off"
            onChange={(event) => onChange({ autoRenameTagLanguages: event.target.value })}
            className={inputClass}
          />
          <p id="editor-settings-tags-hint" className="mt-1 text-[11px] text-zinc-500">
            Editing either tag updates its pair. Use * for all languages or list IDs such as html, xml, typescriptreact. Clear to disable.
          </p>
        </div>
        <Toggle id="editor-settings-smooth" label="Smooth scrolling" checked={value.smoothScrolling} disabled={busy} onChange={(smoothScrolling) => onChange({ smoothScrolling })} />
      </Section>

      <Section id="editor-settings-save" title="Saving">
        <SelectField<EditorAutoSave>
          id="editor-settings-autosave"
          label="Auto save"
          value={value.autoSave}
          options={[
            { value: "off", label: "Off" },
            { value: "afterDelay", label: "After a delay" },
            { value: "onFocusChange", label: "When the editor loses focus" },
          ]}
          disabled={busy}
          onChange={(autoSave) => onChange({ autoSave })}
        />
        <NumberField
          id="editor-settings-autosave-delay"
          label="Delay (ms)"
          value={value.autoSaveDelay}
          min={200}
          max={60000}
          step={100}
          disabled={busy || value.autoSave !== "afterDelay"}
          onChange={(autoSaveDelay) => onChange({ autoSaveDelay })}
        />
        <Toggle id="editor-settings-format" label="Format on save" checked={value.formatOnSave} disabled={busy} onChange={(formatOnSave) => onChange({ formatOnSave })} />
      </Section>

      <LanguageServersSection
        busy={busy}
        enabled={value.languageServersEnabled}
        servers={value.languageServers}
        onEnabledChange={(languageServersEnabled) => onChange({ languageServersEnabled })}
        onServersChange={(languageServers) => onChange({ languageServers })}
      />

      <div id="editor-settings-footer" className="flex items-center justify-between">
        <button id="editor-settings-reset" type="button" disabled={busy} onClick={onReset} className="text-xs text-zinc-500 hover:text-zinc-200 disabled:opacity-50">
          Restore defaults
        </button>
      </div>
      {error ? (
        <p id="editor-settings-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
});
