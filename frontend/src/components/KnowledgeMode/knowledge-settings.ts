export const knowledgeSettingsSections = [
  {
    id: "appearance",
    title: "Appearance",
    fields: [
      { id: "default-view", key: "defaultView", label: "Default view", options: [
        { id: "view-live", value: "live", label: "Live Preview" },
        { id: "view-preview", value: "preview", label: "Reading" },
        { id: "view-source", value: "source", label: "Source" },
        { id: "view-split", value: "split", label: "Split" },
      ] },
      { id: "font-size", key: "fontSize", label: "Note font size", min: 10, max: 32 },
      { id: "readable", key: "readableLineLength", label: "Readable line length" },
      { id: "frontmatter", key: "showFrontmatter", label: "Show frontmatter" },
      { id: "folds", key: "foldHeadings", label: "Fold headings" },
      { id: "properties", key: "showProperties", label: "Show properties" },
    ],
  },
  {
    id: "editor",
    title: "Editor",
    fields: [
      { id: "editor-font-size", key: "editorFontSize", label: "Source font size", min: 8, max: 32 },
      { id: "tab-size", key: "tabSize", label: "Tab size", min: 1, max: 8 },
      { id: "word-wrap", key: "wordWrap", label: "Word wrap" },
      { id: "line-numbers", key: "showLineNumbers", label: "Line numbers" },
      { id: "minimap", key: "minimap", label: "Minimap" },
      { id: "insert-spaces", key: "insertSpaces", label: "Insert spaces" },
    ],
  },
  {
    id: "files",
    title: "Files",
    fields: [
      { id: "new-folder", key: "newNoteFolder", label: "New note folder", folder: true },
      { id: "attachment-folder", key: "attachmentFolder", label: "Attachment folder", folder: true },
      { id: "templates-folder", key: "templatesFolder", label: "Templates folder", folder: true },
      { id: "hidden-file-globs", key: "hiddenFileGlobs", label: "Hidden file globs", globs: true },
      { id: "aliases", key: "showAliases", label: "Show aliases in titles" },
    ],
  },
  {
    id: "links",
    title: "Links",
    fields: [
      { id: "backlinks", key: "showBacklinks", label: "Show backlinks pane" },
      { id: "missing", key: "createMissingNotes", label: "Create notes from unresolved links" },
      { id: "new-pane", key: "openLinksInNewPane", label: "Open note links in a new pane" },
      { id: "external-links", key: "externalLinkTarget", label: "External links", options: [
        { id: "external-default", value: "default", label: "Default browser" },
        { id: "external-modal", value: "modal", label: "Open in modal" },
      ] },
      { id: "unresolved", key: "showUnresolvedLinks", label: "Show unresolved links" },
      { id: "hover", key: "hoverPreview", label: "Hover preview" },
    ],
  },
  {
    id: "autosave",
    title: "Save and recovery",
    fields: [
      { id: "autosave-mode", key: "autoSave", label: "Auto save", options: [
        { id: "autosave-off", value: "off", label: "Off" },
        { id: "autosave-after-delay", value: "afterDelay", label: "After a delay" },
        { id: "autosave-focus", value: "onFocusChange", label: "When the note loses focus" },
      ] },
      { id: "autosave-delay", key: "autoSaveDelay", label: "Delay (ms)", min: 200, max: 60000, step: 100 },
      { id: "recovery", key: "recoveryLimit", label: "Snapshots to keep", min: 1, max: 100 },
      { id: "trash", key: "useTrash", label: "Move deleted notes to trash" },
      { id: "trash-folder", key: "trashFolder", label: "Trash folder", folder: true },
    ],
  },
] as const;

export type KnowledgeSettingsSection = typeof knowledgeSettingsSections[number];
export type KnowledgeSetting = KnowledgeSettingsSection["fields"][number];

export function visibleKnowledgeSettings(active: KnowledgeSettingsSection["id"], query: string) {
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return knowledgeSettingsSections.filter(section => section.id === active);

  return knowledgeSettingsSections.map(section => ({
    ...section,
    fields: section.fields.filter(field => {
      const options = "options" in field ? field.options.map(option => option.label).join(" ") : "";
      const text = [section.title, field.label, field.key, options].join(" ").toLowerCase();
      return tokens.every(token => text.includes(token));
    }),
  })).filter(section => section.fields.length > 0);
}
