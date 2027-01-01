import { createContext, useContext, type ReactNode } from "react";
import { tagRenameEnabled } from "../../lib/monaco/tag-pairs";
import { DEFAULT_COLOR_MODE, DEFAULT_THEME, type ColorMode, type ThemeId } from "../../lib/appearance";
import { DEFAULT_CHAT_METRICS, type ChatMetrics } from "../../lib/chat-metrics";
import { DEFAULT_AGENT_ALERTS, normalizeAgentAlerts } from "../../lib/agent-alerts";
import { DEFAULT_AI_CHAT_SETTINGS, DEFAULT_CHAT_SETTINGS, DEFAULT_EDITOR_SETTINGS, DEFAULT_STATUS_BAR_TASKS_VIEW } from "../../lib/stores/settings";
import { DEFAULT_PROJECTS_METRICS, type ProjectsMetrics } from "../../lib/projects-metrics";
import { DEFAULT_EXPLORER_METRICS, type ExplorerMetrics } from "../../lib/explorer-metrics";
import { DEFAULT_SEARCH_METRICS, type SearchMetrics } from "../../lib/search-metrics";
import { DEFAULT_SKILLS_METRICS, type SkillsMetrics } from "../../lib/skills-metrics";
import { DEFAULT_STATUS_BAR_METRICS, type StatusBarMetrics } from "../../lib/status-bar-metrics";
import { DEFAULT_TERMINAL_METRICS, type TerminalMetrics } from "../../lib/terminal-metrics";
import { DEFAULT_BASE_FONT, DEFAULT_ZOOM } from "../../lib/zoom";
import { folderColorMode, type TreeStyle } from "../../lib/tree-style";
import type { AgentAlertRule, AgentAlerts, AiChatAlertRule, AiChatAlerts, AiChatSettings, ChatSettings, CommitVerbosity, EditorSettings, StatusBarTasksView } from "../../../../types/git";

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
  baseFont: number;
  zoom: number;
  theme: ThemeId;
  colorMode: ColorMode;
  projects: ProjectsMetrics;
  explorer: ExplorerMetrics;
  search: SearchMetrics;
  skills: SkillsMetrics;
  terminal: TerminalMetrics;
  statusBar: StatusBarMetrics;
  statusBarTasksView?: StatusBarTasksView;
  chat: ChatMetrics;
  chatSettings: ChatSettings;
  editor: EditorSettings;
  toolbarLabels?: boolean;
  iconOnlyTabs?: boolean;
  tabStyle?: import("../../../../types/git").TabStyle;
  treeStyle?: TreeStyle;
  commitVerbosity?: CommitVerbosity;
  agentModelIgnore?: string;
  agentAlerts?: AgentAlerts;
  aiChatAlerts?: AiChatAlerts;
  aiChat?: Pick<AiChatSettings, "presets" | "provider" | "models" | "modelIgnore" | "hiddenModels" | "cloudflareAccountId" | "requestyRegion" | "litellmBaseUrl">;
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

  mark("app-settings-base-font-block", input.baseFont !== DEFAULT_BASE_FONT);
  mark("app-settings-zoom-block", input.zoom !== DEFAULT_ZOOM);
  section("appearance-settings", "app-settings-base-font-block", "app-settings-zoom-block");
  mark("app-settings-mode-block", input.colorMode !== DEFAULT_COLOR_MODE);
  if (input.theme !== DEFAULT_THEME) ids.add("appearance-settings-theme");
  section("appearance-settings-theme", "app-settings-mode-block");

  mark("projects-row-height-block", input.projects.rowHeight !== DEFAULT_PROJECTS_METRICS.rowHeight);
  mark("projects-padding-block", input.projects.padding !== DEFAULT_PROJECTS_METRICS.padding);
  mark("projects-text-size-block", input.projects.textSize !== DEFAULT_PROJECTS_METRICS.textSize);
  mark("projects-bottom-padding-block", input.projects.bottomPadding !== DEFAULT_PROJECTS_METRICS.bottomPadding);
  section("appearance-settings-projects", "projects-row-height-block", "projects-padding-block", "projects-text-size-block", "projects-bottom-padding-block");
  mark("explorer-row-height-block", input.explorer.rowHeight !== DEFAULT_EXPLORER_METRICS.rowHeight);
  mark("explorer-padding-block", input.explorer.padding !== DEFAULT_EXPLORER_METRICS.padding);
  mark("explorer-text-size-block", input.explorer.textSize !== DEFAULT_EXPLORER_METRICS.textSize);
  section("appearance-settings-explorer", "explorer-row-height-block", "explorer-padding-block", "explorer-text-size-block");

  mark("search-text-size-block", input.search.textSize !== DEFAULT_SEARCH_METRICS.textSize);
  mark("search-spacing-block", input.search.spacing !== DEFAULT_SEARCH_METRICS.spacing);
  mark("search-row-height-block", input.search.rowHeight !== DEFAULT_SEARCH_METRICS.rowHeight);
  section("appearance-settings-search", "search-text-size-block", "search-spacing-block", "search-row-height-block");

  mark("skills-row-height-block", input.skills.rowHeight !== DEFAULT_SKILLS_METRICS.rowHeight);
  mark("skills-header-size-block", input.skills.headerSize !== DEFAULT_SKILLS_METRICS.headerSize);
  mark("skills-description-size-block", input.skills.descriptionSize !== DEFAULT_SKILLS_METRICS.descriptionSize);
  section("appearance-settings-skills", "skills-row-height-block", "skills-header-size-block", "skills-description-size-block");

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
  mark("status-bar-tasks-view-field", input.statusBarTasksView !== undefined && input.statusBarTasksView !== DEFAULT_STATUS_BAR_TASKS_VIEW);
  mark("status-bar-task-gap-block", input.statusBar.taskGap !== DEFAULT_STATUS_BAR_METRICS.taskGap);
  section("appearance-settings-status-bar", "status-bar-text-size-block", "status-bar-group-gap-block", "status-bar-tasks-view-field", "status-bar-task-gap-block");

  const editor = input.editor;
  const defaults = DEFAULT_EDITOR_SETTINGS;
  mark("completion-enabled-label", editor.completionEnabled !== defaults.completionEnabled);
  mark("completion-model-field", !!editor.completionModel);
  mark("completion-delay-field", editor.completionDelay !== defaults.completionDelay);
  mark("completion-tokens-field", editor.completionTokens !== defaults.completionTokens);
  mark("completion-multiline-label", editor.completionMultiline !== defaults.completionMultiline);
  mark("completion-always-ignore-field", editor.completionAlwaysIgnore !== defaults.completionAlwaysIgnore);
  section("editor-settings-completion", "completion-enabled-label", "completion-model-field", "completion-delay-field",
    "completion-tokens-field", "completion-multiline-label", "completion-always-ignore-field");
  mark("editor-settings-font-field", editor.fontFamily.trim() !== defaults.fontFamily);
  mark("editor-settings-font-size-field", editor.fontSize !== defaults.fontSize);
  mark("editor-settings-line-height-field", editor.lineHeight !== defaults.lineHeight);
  mark("editor-settings-ligatures-label", editor.ligatures !== defaults.ligatures);
  mark("editor-settings-word-wrap-label", editor.wordWrap !== defaults.wordWrap);
  mark("editor-wrapGlobs", editor.wrapGlobs !== defaults.wrapGlobs);
  mark("editor-noWrapGlobs", editor.noWrapGlobs !== defaults.noWrapGlobs);
  section("editor-settings-text", "editor-settings-font-field", "editor-settings-font-size-field", "editor-settings-line-height-field", "editor-settings-ligatures-label", "editor-settings-word-wrap-label", "editor-wrapGlobs", "editor-noWrapGlobs");

  mark("editor-settings-tab-size-field", editor.tabSize !== defaults.tabSize);
  mark("editor-settings-insert-spaces-field", editor.insertSpaces !== defaults.insertSpaces);
  section("editor-settings-indent", "editor-settings-tab-size-field", "editor-settings-insert-spaces-field");

  mark("editor-settings-line-numbers-field", editor.lineNumbers !== defaults.lineNumbers);
  mark("editor-settings-whitespace-field", editor.renderWhitespace !== defaults.renderWhitespace);
  mark("editor-settings-cursor-field", editor.cursorStyle !== defaults.cursorStyle);
  mark("editor-settings-minimap-label", editor.minimap !== defaults.minimap);
  mark("editor-settings-fold-levels", editor.foldLevels.length > 0);
  mark("editor-settings-fold-sub-label", editor.foldSubLevels);
  mark("editor-settings-sticky-label", editor.stickyScroll !== defaults.stickyScroll);
  mark("editor-settings-brackets-label", editor.bracketPairs !== defaults.bracketPairs);
  mark("editor-settings-auto-close-tag-label", editor.autoCloseTag !== defaults.autoCloseTag);
  mark("editor-settings-auto-rename-tag-label", tagRenameEnabled(editor) !== tagRenameEnabled(defaults));
  mark("editor-settings-tags-field", editor.autoRenameTagLanguages !== defaults.autoRenameTagLanguages);
  mark("editor-settings-smooth-label", editor.smoothScrolling !== defaults.smoothScrolling);
  section(
    "editor-settings-view",
    "editor-settings-fold-levels",
    "editor-settings-fold-sub-label",
    "editor-settings-auto-close-tag-label",
    "editor-settings-auto-rename-tag-label",
    "editor-settings-tags-field",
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

  const sendKeyChanged = input.chatSettings.sendKey !== DEFAULT_CHAT_SETTINGS.sendKey;
  mark("chat-settings-sending", sendKeyChanged);
  mark("chat-settings-send-key-" + input.chatSettings.sendKey, sendKeyChanged);
  mark("chat-settings-auto-lists-label", input.chatSettings.autoLists !== DEFAULT_CHAT_SETTINGS.autoLists);
  mark("chat-settings-spell-check-label", input.chatSettings.spellCheck !== DEFAULT_CHAT_SETTINGS.spellCheck);
  section("chat-settings-composer", "chat-settings-auto-lists-label", "chat-settings-spell-check-label");
  section("agent-settings-run", "chat-settings-sending", "chat-settings-composer");

  if (input.toolbarLabels !== undefined) {
    mark("appearance-settings-toolbar-labels-label", input.toolbarLabels !== false);
  }
  mark("appearance-settings-icon-only-tabs-label", input.iconOnlyTabs === true);
  if (input.tabStyle) {
    mark("tabs-width-block", input.tabStyle.width !== 0);
    mark("tabs-title-label", !input.tabStyle.showTitle);
    mark("tabs-text-size-block", input.tabStyle.textSize !== 12);
    mark("tabs-padding-block", input.tabStyle.padding !== 12);
    mark("tabs-vertical-padding-block", input.tabStyle.verticalPadding !== 0);
  }
  if (input.treeStyle) {
    const colorMode = folderColorMode(input.treeStyle);
    mark("appearance-settings-folder-indicator-label", input.treeStyle.folderIndicator);
    mark("appearance-settings-folder-color-block", colorMode !== null);
    mark(
      "appearance-settings-folder-unique-label",
      input.treeStyle.folderColorBackgroundUnique || input.treeStyle.folderFontColorUnique,
    );
  }
  section(
    "appearance-settings-interface",
    "appearance-settings-toolbar-labels-label",
    "appearance-settings-icon-only-tabs-label",
    "appearance-settings-folder-indicator-label",
    "appearance-settings-folder-color-block",
    "appearance-settings-folder-unique-label",
  );

  if (input.commitVerbosity !== undefined) {
    mark("git-ai-verbosity-field", input.commitVerbosity !== "quick");
    section("git-ai-section", "git-ai-verbosity-field");
  }

  mark("agent-settings-model-ignore", !!input.agentModelIgnore?.trim());
  if (input.agentAlerts) {
    const agentAlerts = normalizeAgentAlerts(input.agentAlerts);
    mark("notifications-agent-background", agentAlerts.whenBackground !== DEFAULT_AGENT_ALERTS.whenBackground);
    markAlertRule("notifications-agent-done", agentAlerts.done, DEFAULT_AGENT_ALERTS.done);
    markAlertRule("notifications-agent-approval", agentAlerts.approval, DEFAULT_AGENT_ALERTS.approval);
    markAlertRule("notifications-agent-attention", agentAlerts.attention, DEFAULT_AGENT_ALERTS.attention);
    markAlertRule("notifications-agent-failure", agentAlerts.failure, DEFAULT_AGENT_ALERTS.failure);
    markAlertRule("notifications-agent-cancelled", agentAlerts.cancelled, DEFAULT_AGENT_ALERTS.cancelled);
  }
  if (input.aiChat) {
    const aiChat = input.aiChat;
    mark("ai-chat-settings-model-ignore", !!aiChat.modelIgnore?.trim());
    mark("ai-chat-settings-presets", !!aiChat.presets?.length);
    mark("ai-chat-settings-provider", aiChat.provider !== DEFAULT_AI_CHAT_SETTINGS.provider);
    mark("ai-chat-settings-cloudflare-account", aiChat.cloudflareAccountId.trim() !== DEFAULT_AI_CHAT_SETTINGS.cloudflareAccountId);
    mark("ai-chat-settings-requesty-region", aiChat.requestyRegion !== DEFAULT_AI_CHAT_SETTINGS.requestyRegion);
    mark("ai-chat-settings-litellm-url", (aiChat.litellmBaseUrl.trim() || DEFAULT_AI_CHAT_SETTINGS.litellmBaseUrl) !== DEFAULT_AI_CHAT_SETTINGS.litellmBaseUrl);
    mark(
      "ai-chat-settings-models",
      Object.keys(aiChat.models ?? {}).length > 0 || Object.values(aiChat.hiddenModels ?? {}).some((ids) => ids.length > 0),
    );
    mark("ai-chat-settings-models-default", Object.keys(aiChat.models ?? {}).length > 0);
    section("ai-chat-settings-provider", "ai-chat-settings-cloudflare-account", "ai-chat-settings-requesty-region", "ai-chat-settings-litellm-url");
  }

  if (input.aiChatAlerts) {
    const aiChatAlerts = input.aiChatAlerts;
    const defaultAiChat = DEFAULT_AI_CHAT_SETTINGS.alerts;
    mark("notifications-ai-chat-background", aiChatAlerts.whenBackground !== defaultAiChat.whenBackground);
    markAlertRule("notifications-ai-chat-done", aiChatAlerts.done, defaultAiChat.done);
    markAlertRule("notifications-ai-chat-failure", aiChatAlerts.failure, defaultAiChat.failure);
    markAlertRule("notifications-ai-chat-cancelled", aiChatAlerts.cancelled, defaultAiChat.cancelled);
  }
  section(
    "notification-settings-table",
    "notifications-agent-background",
    "notifications-agent-done",
    "notifications-agent-approval",
    "notifications-agent-attention",
    "notifications-agent-failure",
    "notifications-agent-cancelled",
    "notifications-ai-chat-background",
    "notifications-ai-chat-done",
    "notifications-ai-chat-failure",
    "notifications-ai-chat-cancelled",
  );

  return ids;

  function markAlertRule(id: string, rule: AgentAlertRule | AiChatAlertRule | undefined, fallback: AgentAlertRule | AiChatAlertRule) {
    mark(id, (rule?.sound ?? fallback.sound) !== fallback.sound || (rule?.notify ?? fallback.notify) !== fallback.notify);
  }
}
