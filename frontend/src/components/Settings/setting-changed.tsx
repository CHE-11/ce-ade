import { createContext, useContext, type ReactNode } from "react";
import { DEFAULT_COLOR_MODE, DEFAULT_THEME, type ColorMode, type ThemeId } from "../../lib/appearance";
import { DEFAULT_CHAT_METRICS, type ChatMetrics } from "../../lib/chat-metrics";
import { DEFAULT_EDITOR_SETTINGS } from "../../lib/stores/settings";
import { DEFAULT_EXPLORER_METRICS, type ExplorerMetrics } from "../../lib/explorer-metrics";
import { DEFAULT_PROJECTS_METRICS, type ProjectsMetrics } from "../../lib/projects-metrics";
import { DEFAULT_SEARCH_METRICS, type SearchMetrics } from "../../lib/search-metrics";
import { DEFAULT_STATUS_BAR_METRICS, type StatusBarMetrics } from "../../lib/status-bar-metrics";
import { DEFAULT_TERMINAL_METRICS, type TerminalMetrics } from "../../lib/terminal-metrics";
import { DEFAULT_BASE_FONT, DEFAULT_ZOOM } from "../../lib/zoom";
import type { EditorSettings } from "../../../../types/git";

const ChangedSettingsContext = createContext<ReadonlySet<string>>(new Set());

export function ChangedSettingsProvider({ ids, children }: { ids: ReadonlySet<string>; children: ReactNode }) {
  return <ChangedSettingsContext.Provider value={ids}>{children}</ChangedSettingsContext.Provider>;
}

export function useSettingChanged(id: string) {
  return useContext(ChangedSettingsContext).has(id);
}

export function useChangedClass(id: string) {
  return useSettingChanged(id) ? "border-l-2 border-sky-400 pl-2" : "";
}

export function ChangedMark({ id }: { id: string }) {
  const changed = useSettingChanged(id);
  if (!changed) return null;
  return <span id={`${id}-changed`} title="Changed from the default" className="mr-1 inline-block size-1.5 shrink-0 rounded-full bg-sky-400 align-middle" />;
}

type ChangedInput = {
  folder: string;
  singleProjectOpen: boolean;
  baseFont: number;
  zoom: number;
  theme: ThemeId;
  colorMode: ColorMode;
  projects: ProjectsMetrics;
  explorer: ExplorerMetrics;
  search: SearchMetrics;
  terminal: TerminalMetrics;
  statusBar: StatusBarMetrics;
  chat: ChatMetrics;
  editor: EditorSettings;
};

/** Ids of settings and sections whose value is not the built-in default. */
export function changedSettingIds(input: ChangedInput) {
  const ids = new Set<string>();
  const mark = (id: string, changed: boolean) => {
    if (changed) ids.add(id);
  };
  const section = (id: string, ...children: string[]) => {
    if (children.some((child) => ids.has(child))) ids.add(id);
  };

  mark("app-settings-folder-field", input.folder.trim() !== "");
  section("app-settings-location", "app-settings-folder-field");
  mark("app-settings-single-project-label", input.singleProjectOpen);
  section("app-settings-projects", "app-settings-single-project-label");

  mark("app-settings-base-font-block", input.baseFont !== DEFAULT_BASE_FONT);
  mark("app-settings-zoom-block", input.zoom !== DEFAULT_ZOOM);
  section("appearance-settings", "app-settings-base-font-block", "app-settings-zoom-block");
  mark("app-settings-mode-block", input.colorMode !== DEFAULT_COLOR_MODE);
  if (input.theme !== DEFAULT_THEME) ids.add("appearance-settings-theme");
  section("appearance-settings-theme", "app-settings-mode-block");

  mark("projects-row-height-block", input.projects.rowHeight !== DEFAULT_PROJECTS_METRICS.rowHeight);
  mark("projects-padding-block", input.projects.padding !== DEFAULT_PROJECTS_METRICS.padding);
  mark("projects-text-size-block", input.projects.textSize !== DEFAULT_PROJECTS_METRICS.textSize);
  section("appearance-settings-projects", "projects-row-height-block", "projects-padding-block", "projects-text-size-block");

  mark("explorer-row-height-block", input.explorer.rowHeight !== DEFAULT_EXPLORER_METRICS.rowHeight);
  mark("explorer-padding-block", input.explorer.padding !== DEFAULT_EXPLORER_METRICS.padding);
  mark("explorer-text-size-block", input.explorer.textSize !== DEFAULT_EXPLORER_METRICS.textSize);
  section("appearance-settings-explorer", "explorer-row-height-block", "explorer-padding-block", "explorer-text-size-block");

  mark("search-text-size-block", input.search.textSize !== DEFAULT_SEARCH_METRICS.textSize);
  mark("search-spacing-block", input.search.spacing !== DEFAULT_SEARCH_METRICS.spacing);
  mark("search-row-height-block", input.search.rowHeight !== DEFAULT_SEARCH_METRICS.rowHeight);
  section("appearance-settings-search", "search-text-size-block", "search-spacing-block", "search-row-height-block");

  mark("chat-text-size-block", input.chat.textSize !== DEFAULT_CHAT_METRICS.textSize);
  mark("chat-line-height-block", input.chat.lineHeight !== DEFAULT_CHAT_METRICS.lineHeight);
  mark("chat-message-gap-block", input.chat.messageGap !== DEFAULT_CHAT_METRICS.messageGap);
  mark("chat-width-block", input.chat.width !== DEFAULT_CHAT_METRICS.width);
  section("appearance-settings-chat", "chat-text-size-block", "chat-line-height-block", "chat-message-gap-block", "chat-width-block");

  mark("terminal-font-size-block", input.terminal.fontSize !== DEFAULT_TERMINAL_METRICS.fontSize);
  mark("terminal-line-height-block", input.terminal.lineHeight !== DEFAULT_TERMINAL_METRICS.lineHeight);
  section("appearance-settings-terminal", "terminal-font-size-block", "terminal-line-height-block");

  mark("status-bar-text-size-block", input.statusBar.textSize !== DEFAULT_STATUS_BAR_METRICS.textSize);
  mark("status-bar-group-gap-block", input.statusBar.groupGap !== DEFAULT_STATUS_BAR_METRICS.groupGap);
  section("appearance-settings-status-bar", "status-bar-text-size-block", "status-bar-group-gap-block");

  const editor = input.editor;
  const defaults = DEFAULT_EDITOR_SETTINGS;
  mark("editor-settings-font-field", editor.fontFamily.trim() !== defaults.fontFamily);
  mark("editor-settings-font-size-field", editor.fontSize !== defaults.fontSize);
  mark("editor-settings-line-height-field", editor.lineHeight !== defaults.lineHeight);
  mark("editor-settings-ligatures-label", editor.ligatures !== defaults.ligatures);
  mark("editor-settings-word-wrap-label", editor.wordWrap !== defaults.wordWrap);
  section("editor-settings-text", "editor-settings-font-field", "editor-settings-font-size-field", "editor-settings-line-height-field", "editor-settings-ligatures-label", "editor-settings-word-wrap-label");

  mark("editor-settings-tab-size-field", editor.tabSize !== defaults.tabSize);
  mark("editor-settings-insert-spaces-field", editor.insertSpaces !== defaults.insertSpaces);
  section("editor-settings-indent", "editor-settings-tab-size-field", "editor-settings-insert-spaces-field");

  mark("editor-settings-line-numbers-field", editor.lineNumbers !== defaults.lineNumbers);
  mark("editor-settings-whitespace-field", editor.renderWhitespace !== defaults.renderWhitespace);
  mark("editor-settings-cursor-field", editor.cursorStyle !== defaults.cursorStyle);
  mark("editor-settings-minimap-label", editor.minimap !== defaults.minimap);
  mark("editor-settings-sticky-label", editor.stickyScroll !== defaults.stickyScroll);
  mark("editor-settings-brackets-label", editor.bracketPairs !== defaults.bracketPairs);
  mark("editor-settings-smooth-label", editor.smoothScrolling !== defaults.smoothScrolling);
  section(
    "editor-settings-view",
    "editor-settings-line-numbers-field",
    "editor-settings-whitespace-field",
    "editor-settings-cursor-field",
    "editor-settings-minimap-label",
    "editor-settings-sticky-label",
    "editor-settings-brackets-label",
    "editor-settings-smooth-label",
  );

  mark("editor-settings-autosave-field", editor.autoSave !== defaults.autoSave);
  mark("editor-settings-autosave-delay-field", editor.autoSaveDelay !== defaults.autoSaveDelay);
  mark("editor-settings-format-label", editor.formatOnSave !== defaults.formatOnSave);
  section("editor-settings-save", "editor-settings-autosave-field", "editor-settings-autosave-delay-field", "editor-settings-format-label");

  mark("editor-settings-lsp-enabled-label", editor.languageServersEnabled !== defaults.languageServersEnabled);
  mark("editor-settings-lsp", editor.languageServersEnabled !== defaults.languageServersEnabled || JSON.stringify(editor.languageServers) !== JSON.stringify(defaults.languageServers));

  return ids;
}
