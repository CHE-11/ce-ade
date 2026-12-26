import type { ReactNode } from "react";
import { Dialog } from "../Dialogs/Dialog";
import { NumberInput } from "../NumberInput";
import { SettingsSwitch } from "../Settings/SettingsSwitch";
import { DEFAULT_VAULT_SETTINGS, type KnowledgeAutoSave, type KnowledgeView, type VaultSettings } from "@/lib/knowledge-vault";

const fieldClass = "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500";
const labelClass = "mb-1 block text-xs text-zinc-400";

type Props = {
  open: boolean;
  settings: VaultSettings;
  onChange: (settings: VaultSettings) => void;
  onClose: () => void;
};

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="flex flex-col gap-3">
      <h3 id={id + "-heading"} className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">{title}</h3>
      <div id={id + "-body"} className="grid grid-cols-1 gap-3 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Toggle({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label id={id + "-label"} htmlFor={id} className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200">
      <SettingsSwitch id={id} checked={checked} onChange={event => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

function NumberField({ id, label, value, min, max, step = 1, disabled, onChange }: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div id={id + "-field"}>
      <label id={id + "-label"} htmlFor={id} className={labelClass}>{label}</label>
      <NumberInput id={id} value={value} min={min} max={max} step={step} disabled={disabled} onChange={onChange} className={fieldClass} />
    </div>
  );
}

export function KnowledgeSettingsDialog({ open, settings, onChange, onClose }: Props) {
  function patch(next: Partial<VaultSettings>) {
    onChange({ ...settings, ...next });
  }

  function folder(id: string, label: string, value: string, key: "newNoteFolder" | "dailyNotesFolder" | "attachmentFolder" | "templatesFolder" | "trashFolder") {
    return (
      <div id={id}>
        <label id={id + "-label"} htmlFor={id + "-input"} className={labelClass}>{label}</label>
        <input id={id + "-input"} value={value} spellCheck={false} className={fieldClass} onChange={event => patch({ [key]: event.target.value })} />
      </div>
    );
  }

  return (
    <Dialog
      id="knowledge-settings-dialog"
      title="Knowledge settings"
      open={open}
      onClose={onClose}
      panelClassName="max-w-3xl"
      headerActions={(
        <button id="knowledge-settings-close" type="button" className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white" onClick={onClose}>
          Close
        </button>
      )}
    >
      <div id="knowledge-settings-form" className="flex flex-col gap-6 pb-2">
        <Section id="knowledge-settings-appearance" title="Appearance">
          <div id="knowledge-settings-default-view">
            <label id="knowledge-settings-default-view-label" htmlFor="knowledge-settings-default-view-input" className={labelClass}>Default view</label>
            <select id="knowledge-settings-default-view-input" value={settings.defaultView} className={fieldClass} onChange={event => patch({ defaultView: event.target.value as KnowledgeView })}>
              <option id="knowledge-settings-view-live" value="live">Live Preview</option>
              <option id="knowledge-settings-view-preview" value="preview">Reading</option>
              <option id="knowledge-settings-view-source" value="source">Source</option>
              <option id="knowledge-settings-view-split" value="split">Split</option>
            </select>
          </div>
          <NumberField id="knowledge-settings-font-size" label="Note font size" value={settings.fontSize} min={10} max={32} onChange={fontSize => patch({ fontSize })} />
          <Toggle id="knowledge-settings-readable" label="Readable line length" checked={settings.readableLineLength} onChange={readableLineLength => patch({ readableLineLength })} />
          <Toggle id="knowledge-settings-frontmatter" label="Show frontmatter" checked={settings.showFrontmatter} onChange={showFrontmatter => patch({ showFrontmatter })} />
          <Toggle id="knowledge-settings-folds" label="Fold headings" checked={settings.foldHeadings} onChange={foldHeadings => patch({ foldHeadings })} />
          <Toggle id="knowledge-settings-backlinks" label="Show backlinks pane" checked={settings.showBacklinks} onChange={showBacklinks => patch({ showBacklinks })} />
        </Section>

        <Section id="knowledge-settings-editor" title="Editor">
          <NumberField id="knowledge-settings-editor-font-size" label="Source font size" value={settings.editorFontSize} min={8} max={32} onChange={editorFontSize => patch({ editorFontSize })} />
          <NumberField id="knowledge-settings-tab-size" label="Tab size" value={settings.tabSize} min={1} max={8} onChange={tabSize => patch({ tabSize })} />
          <Toggle id="knowledge-settings-word-wrap" label="Word wrap" checked={settings.wordWrap} onChange={wordWrap => patch({ wordWrap })} />
          <Toggle id="knowledge-settings-line-numbers" label="Line numbers" checked={settings.showLineNumbers} onChange={showLineNumbers => patch({ showLineNumbers })} />
          <Toggle id="knowledge-settings-minimap" label="Minimap" checked={settings.minimap} onChange={minimap => patch({ minimap })} />
          <Toggle id="knowledge-settings-insert-spaces" label="Insert spaces" checked={settings.insertSpaces} onChange={insertSpaces => patch({ insertSpaces })} />
        </Section>

        <Section id="knowledge-settings-autosave" title="Auto save">
          <div id="knowledge-settings-autosave-mode">
            <label id="knowledge-settings-autosave-mode-label" htmlFor="knowledge-settings-autosave-mode-input" className={labelClass}>Auto save</label>
            <select id="knowledge-settings-autosave-mode-input" value={settings.autoSave} className={fieldClass} onChange={event => patch({ autoSave: event.target.value as KnowledgeAutoSave })}>
              <option id="knowledge-settings-autosave-off" value="off">Off</option>
              <option id="knowledge-settings-autosave-delay" value="afterDelay">After a delay</option>
              <option id="knowledge-settings-autosave-focus" value="onFocusChange">When the note loses focus</option>
            </select>
          </div>
          <NumberField id="knowledge-settings-autosave-delay" label="Delay (ms)" value={settings.autoSaveDelay} min={200} max={60000} step={100} disabled={settings.autoSave !== "afterDelay"} onChange={autoSaveDelay => patch({ autoSaveDelay })} />
        </Section>

        <Section id="knowledge-settings-files" title="Files and links">
          {folder("knowledge-settings-new-folder", "New note folder", settings.newNoteFolder, "newNoteFolder")}
          {folder("knowledge-settings-daily-folder", "Daily notes folder", settings.dailyNotesFolder, "dailyNotesFolder")}
          {folder("knowledge-settings-attachment-folder", "Attachment folder", settings.attachmentFolder, "attachmentFolder")}
          <Toggle id="knowledge-settings-missing" label="Create notes from unresolved links" checked={settings.createMissingNotes} onChange={createMissingNotes => patch({ createMissingNotes })} />
          <Toggle id="knowledge-settings-new-pane" label="Open links in a new pane" checked={settings.openLinksInNewPane} onChange={openLinksInNewPane => patch({ openLinksInNewPane })} />
          <Toggle id="knowledge-settings-unresolved" label="Show unresolved links" checked={settings.showUnresolvedLinks} onChange={showUnresolvedLinks => patch({ showUnresolvedLinks })} />
          {folder("knowledge-settings-templates-folder", "Templates folder", settings.templatesFolder, "templatesFolder")}
          {folder("knowledge-settings-trash-folder", "Trash folder", settings.trashFolder, "trashFolder")}
          <Toggle id="knowledge-settings-properties" label="Show properties" checked={settings.showProperties} onChange={showProperties => patch({ showProperties })} />
          <Toggle id="knowledge-settings-aliases" label="Show aliases in titles" checked={settings.showAliases} onChange={showAliases => patch({ showAliases })} />
          <Toggle id="knowledge-settings-hover" label="Hover preview" checked={settings.hoverPreview} onChange={hoverPreview => patch({ hoverPreview })} />
          <Toggle id="knowledge-settings-trash" label="Move deleted notes to trash" checked={settings.useTrash} onChange={useTrash => patch({ useTrash })} />
          <NumberField id="knowledge-settings-recovery" label="Snapshots to keep" value={settings.recoveryLimit} min={1} max={100} onChange={recoveryLimit => patch({ recoveryLimit })} />
        </Section>

        <div id="knowledge-settings-footer" className="flex items-center justify-between">
          <button id="knowledge-settings-reset" type="button" className="text-xs text-zinc-500 hover:text-zinc-200" onClick={() => onChange({ ...DEFAULT_VAULT_SETTINGS })}>
            Restore defaults
          </button>
          <p id="knowledge-settings-path" className="text-[11px] text-zinc-500">Saved in .ce-ade-vault/settings.json</p>
        </div>
      </div>
    </Dialog>
  );
}
