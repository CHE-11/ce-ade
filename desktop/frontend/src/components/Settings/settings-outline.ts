import { AGENT_ALERT_EVENTS } from "../../lib/agent-alerts";
import { SECURITY_RULES } from "../../lib/agent-security";
import { COLOR_MODE_OPTIONS, THEMES } from "../../lib/appearance";

export type SettingsTabId =
  | "app"
  | "appearance"
  | "chat-mode"
  | "editor"
  | "runner"
  | "chat"
  | "aichat"
  | "agent-providers"
  | "agents"
  | "decision-models"
  | "notifications"
  | "mcp"
  | "git"
  | "browser";

export type SettingsGroupId = "general" | "workspace" | "ai" | "chat-mode";

export const SETTINGS_GROUPS: readonly { id: SettingsGroupId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "workspace", label: "Workspace & Code" },
  { id: "ai", label: "AI & Agents" },
  { id: "chat-mode", label: "Chat" },
];

/** A row search can show or hide without hiding the whole section. */
export type SettingsControl = {
  id: string;
  label: string;
  keywords?: string;
  /** Rows that share a group are filtered together. */
  group?: string;
  /** Stays visible when any control in this group matches. */
  revealedBy?: string;
  /** Shown as its own row in the outline. */
  outline?: boolean;
};

export type SettingsSectionNode = {
  id: string;
  label: string;
  keywords?: string;
  controls?: SettingsControl[];
};

export type SettingsCategory = {
  id: SettingsTabId;
  group: SettingsGroupId;
  label: string;
  description: string;
  keywords?: string;
  /** Hidden when the query does not match the category itself. */
  preambleIds?: string[];
  /** Hidden whenever a query is active, including when the category name matches. */
  hideWhileSearchingIds?: string[];
  sections: SettingsSectionNode[];
};

export type FilteredCategory = {
  category: SettingsCategory;
  /** The category name matched, so every section and control stays visible. */
  broad: boolean;
};

export type SettingsFilterResult = {
  filtering: boolean;
  categories: FilteredCategory[];
  hiddenIds: string[];
};

export type SettingsSearchMatch = {
  key: string;
  categoryId: SettingsTabId;
  categoryLabel: string;
  categoryGroup: SettingsGroupId;
  sectionId: string;
  sectionLabel: string;
  targetId: string;
  label: string;
  keywords?: string;
  isChanged: boolean;
};

const metric = (id: string, label: string, keywords?: string): SettingsControl => ({ id: `${id}-block`, label, keywords });

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  {
    id: "app",
    group: "general",
    label: "Application",
    description: "Settings file location, updates, new project folder, indexing exclusions, and shortcuts.",
    keywords: "app ce-ade updates folder shortcuts",
    preambleIds: ["app-settings-intro"],
    sections: [
      { id: "app-settings-application", label: "Application", keywords: "executable version updates check path install" },
      { id: "app-settings-keep-awake", label: "Keep awake", keywords: "sleep idle agents stuck quiet delay background power minutes" },
      { id: "app-settings-location", label: "App Config", keywords: "settings themes skills plugins conversations ai chat history folder ce-ade.json directory path share home drive open reveal agent transcripts autosave sync summary saved context" },
      { id: "app-settings-time-zone", label: "Time Zone", keywords: "timezone chat sidebar dates times settings backups UTC" },
      {
        id: "app-settings-projects",
        label: "Projects",
        keywords: "default new project folder create",
      },
      { id: "app-settings-indexing", label: "Indexing", keywords: "index ignore .indexignore index.ignore file gitignore patterns exclude search" },
      { id: "app-settings-shortcuts", label: "Keyboard shortcuts", keywords: "keybindings hotkeys remapping shortcuts" },
    ],
  },
  {
    id: "appearance",
    group: "general",
    label: "Appearance",
    description: "Color mode, themes, density presets, interface chrome, and per-panel typography.",
    keywords: "theme look zoom density colors font",
    preambleIds: ["appearance-settings-intro"],
    sections: [
      {
        id: "appearance-settings-theme",
        label: "Theme",
        keywords: "color mode stylesheet ce-ade.css",
        controls: [
          ...COLOR_MODE_OPTIONS.map((option) => ({ id: `app-settings-mode-${option.id}`, label: option.label, keywords: "color mode theme" })),
          ...THEMES.map((theme) => ({ id: `app-settings-theme-${theme.id}`, label: theme.label, keywords: "theme color" })),
        ],
      },
      {
        id: "appearance-settings",
        label: "Scaling & Density",
        keywords: "zoom font scale percent appearance base compact comfortable preset",
        controls: [
          { id: "app-settings-base-font-block", label: "Base font size", keywords: "pixels root default" },
          { id: "app-settings-zoom-block", label: "Text size", keywords: "zoom percent scale" },
        ],
      },
      {
        id: "appearance-settings-interface",
        label: "Interface & Trees",
        keywords: "toolbar labels folder color indent guides tree style background font",
        controls: [
          { id: "appearance-settings-toolbar-labels-label", label: "Show toolbar button labels", keywords: "toolbar text icons labels" },
          { id: "appearance-settings-icon-only-tabs-label", label: "Icon-only tabs", keywords: "compact editor tabs hide names labels agent provider browser terminal settings" },
          { id: "appearance-settings-folder-indicator-label", label: "Folder indent guides", keywords: "tree indent lines" },
          { id: "appearance-settings-folder-color-block", label: "Folder color tinting", keywords: "background font color folders" },
          { id: "appearance-settings-folder-unique-label", label: "Unique color per folder", keywords: "palette rainbow folders" },
        ],
      },
      {
        id: "appearance-settings-tabs",
        label: "Tab style",
        keywords: "editor chat tabs",
        controls: [
          metric("tabs-width", "Width"),
          { id: "tabs-title-label", label: "Show title", keywords: "hide names icons" },
          metric("tabs-text-size", "Text size", "font"),
          metric("tabs-padding", "Horizontal padding", "spacing"),
          metric("tabs-vertical-padding", "Vertical padding", "height spacing"),
        ],
      },
      { id: "appearance-settings-editor", label: "Editor", keywords: "font minimap word wrap" },
      {
        id: "appearance-settings-projects",
        label: "Project Tree",
        keywords: "projects tree list sidebar spacing",
        controls: [metric("projects-row-height", "Row height"), metric("projects-padding", "Padding"), metric("projects-text-size", "Text size", "font"), metric("projects-bottom-padding", "Project Bottom Padding", "spacing gap")],
      },
      {
        id: "appearance-settings-explorer",
        label: "Explorer Tree",
        keywords: "explorer tree list sidebar files context menu",
        controls: [metric("explorer-row-height", "Row height"), metric("explorer-padding", "Padding"), metric("explorer-text-size", "Text size", "font")],
      },
      {
        id: "appearance-settings-search",
        label: "Search & Command Palette",
        keywords: "find results palette",
        controls: [metric("search-text-size", "Text size", "font"), metric("search-spacing", "Spacing"), metric("search-row-height", "Row height")],
      },
      {
        id: "appearance-settings-skills",
        label: "Skills",
        keywords: "skills panel name title description",
        controls: [
          metric("skills-row-height", "Row height"),
          metric("skills-header-size", "Header font size"),
          metric("skills-description-size", "Description font size"),
        ],
      },
      {
        id: "appearance-settings-chat",
        label: "Chat",
        keywords: "agent messages",
        controls: [
          metric("chat-text-size", "Text size", "font"),
          metric("chat-line-height", "Line spacing"),
          metric("chat-message-gap", "Message spacing"),
          metric("chat-width", "Column width"),
        ],
      },
      {
        id: "appearance-settings-terminal",
        label: "Terminal",
        keywords: "shell console",
        controls: [metric("terminal-font-size", "Text size", "font"), metric("terminal-line-height", "Line spacing")],
      },
      {
        id: "appearance-settings-status-bar",
        label: "Status bar",
        keywords: "bottom bar tasks",
        controls: [
          metric("status-bar-text-size", "Text size", "font"),
          metric("status-bar-group-gap", "Group gap"),
          { id: "status-bar-tasks-view-field", label: "Tasks view", keywords: "tasks popover show all layout" },
          metric("status-bar-task-gap", "Task gap", "tasks spacing"),
        ],
      },
    ],
  },
  {
    id: "chat-mode",
    group: "chat-mode",
    label: "Chat",
    description: "Customize chat file editors and the Chat panel.",
    sections: [
      { id: "chat-appearance-settings", label: "Editor", keywords: "chat files agent code editor autosave format on save" },
      { id: "chat-appearance-sync", label: "Sync to Agent Editor" },
      { id: "chat-appearance-editor", label: "Editor Appearance", keywords: "font family size line height ligatures wrap minimap numbers whitespace cursor sticky scroll bracket pairs" },
      { id: "chat-appearance-tree", label: "Tree Appearance", keywords: "tree text size row height horizontal padding sidebar" },
    ],
  },
  {
    id: "editor",
    group: "workspace",
    label: "Editor",
    description: "Typography, indentation, viewport guides, auto-save, formatting, and language servers.",
    keywords: "monaco text code",
    preambleIds: ["editor-settings-intro"],
    sections: [
      {
        id: "editor-settings-text",
        label: "Text",
        keywords: "font",
        controls: [
          { id: "editor-settings-font-field", label: "Font family", keywords: "css monospace" },
          { id: "editor-settings-font-size-field", label: "Font size", keywords: "pixels zoom" },
          { id: "editor-settings-line-height-field", label: "Line height", keywords: "pixels" },
          { id: "editor-settings-ligatures-label", label: "Font ligatures" },
          { id: "editor-settings-word-wrap-label", label: "Wrap long lines", keywords: "word wrap" },
        ],
      },
      {
        id: "editor-settings-completion",
        label: "Inline AI completion",
        keywords: "gateway autocomplete copilot suggestions ghost text",
        controls: [
          { id: "completion-enabled-field", label: "Enable inline suggestions" },
          { id: "completion-model-field", label: "Completion model" },
          { id: "completion-delay-field", label: "Delay" },
          { id: "completion-tokens-field", label: "Maximum output tokens" },
          { id: "completion-multiline-label", label: "Multiline suggestions" },
          { id: "completion-always-ignore-field", label: "Always ignore", keywords: "glob patterns exclusions .suggestionignore suggestion.ignore suggest.ignore" },
        ],
      },
      {
        id: "editor-settings-indent",
        label: "Indentation",
        keywords: "tabs spaces",
        controls: [
          { id: "editor-settings-tab-size-field", label: "Tab size", keywords: "indent width" },
          { id: "editor-settings-insert-spaces-field", label: "Indent with", keywords: "spaces tabs" },
        ],
      },
      {
        id: "editor-settings-view",
        label: "View",
        controls: [
          { id: "editor-settings-line-numbers-field", label: "Line numbers", keywords: "relative" },
          { id: "editor-settings-whitespace-field", label: "Show whitespace", keywords: "render whitespace" },
          { id: "editor-settings-cursor-field", label: "Cursor", keywords: "line block underline caret" },
          { id: "editor-settings-minimap-label", label: "Minimap" },
          { id: "editor-settings-fold-levels", label: "Status bar fold levels" },
          { id: "editor-settings-fold-sub-label", label: "Also fold deeper levels" },
          { id: "editor-settings-sticky-label", label: "Sticky scroll headers", keywords: "sticky scroll" },
          { id: "editor-settings-brackets-label", label: "Color bracket pairs", keywords: "rainbow brackets" },
          { id: "editor-settings-auto-close-tag-label", label: "Auto Close Tag", keywords: "insert matching closing tags html xml jsx tsx" },
          { id: "editor-settings-auto-rename-tag-label", label: "Auto Rename Tag", keywords: "paired tags linked editing html xml jsx tsx" },
          { id: "editor-settings-tags-field", label: "Auto Rename Tag languages", keywords: "language IDs" },
          { id: "editor-settings-smooth-label", label: "Smooth scrolling" },
        ],
      },
      {
        id: "editor-settings-save",
        label: "Saving",
        keywords: "autosave format",
        controls: [
          { id: "editor-settings-autosave-field", label: "Auto save", keywords: "after delay focus" },
          { id: "editor-settings-autosave-delay-field", label: "Delay", keywords: "milliseconds autosave" },
          { id: "editor-settings-format-label", label: "Format on save", keywords: "formatter" },
        ],
      },
      {
        id: "editor-settings-lsp",
        label: "Language servers",
        keywords: "lsp typescript rust diagnostics",
        controls: [{ id: "editor-settings-lsp-enabled-label", label: "Language servers", keywords: "lsp enable" }],
      },
    ],
  },
  {
    id: "runner",
    group: "workspace",
    label: "Code Runner",
    description: "Terminal commands executed when running files by language or file extension.",
    keywords: "run execute terminal command",
    preambleIds: ["code-runner-intro"],
    hideWhileSearchingIds: ["code-runner-filter-field"],
    sections: [
      { id: "code-runner-languages", label: "Languages", keywords: "executor language" },
      { id: "code-runner-extensions", label: "File extensions", keywords: "executor extension dot" },
    ],
  },
  {
    id: "git",
    group: "workspace",
    label: "Git & GitHub",
    description: "GitHub accounts, commit identity, repository defaults, and AI commit message prompts.",
    keywords: "github source control",
    preambleIds: ["git-settings-intro"],
    sections: [
      { id: "git-sync-section", label: "Push and pull", keywords: "github https fine-grained personal access token pat restricted api key" },
      { id: "git-account-section", label: "Account", keywords: "github sign in credential manager username oauth sign out" },
      { id: "git-commits-section", label: "Commits", keywords: "name email identity user.name user.email author" },
      { id: "git-defaults-section", label: "Defaults", keywords: "branch main autocrlf line endings crlf lf" },
      {
        id: "git-ai-section",
        label: "AI commits",
        keywords: "prompt commit message agent pull request",
        controls: [
          { id: "git-ai-verbosity-field", label: "Commit verbosity", keywords: "quick descriptive verbosity commit message" },
        ],
      },
    ],
  },
  {
    id: "agents",
    group: "ai",
    label: "AI Agent",
    description: "Harnesses, models, thinking levels, chat controls and security for coding agents.",
    keywords: "ce-ade daemon runtime service ai assistant provider model thinking price composer codex claude copilot opencode pi antigravity grok custom agent cli auth studio security",
    sections: [
      {
        id: "agent-settings-providers",
        label: "Harnesses and models",
        keywords: "provider model thinking price composer studio enable reorder cli version auth status default timeout",
        controls: [
          { id: "agent-providers-overview", label: "Harnesses & Studio", keywords: "enable reorder cli version auth status default" },
          { id: "agent-runtimes", label: "Agent runtime", keywords: "ce-ade daemon service connection keep running test diagnostics" },
          { id: "agent-providers-default-agent-field", label: "Default agent" },
          { id: "agent-providers-default-model-field", label: "Default model", keywords: "default agent model" },
          { id: "agent-providers-default-thinking-field", label: "Default thinking", keywords: "default agent thinking reasoning" },
          { id: "agent-settings-timeout-field", label: "Turn timeout", keywords: "seconds" },
          { id: "agent-providers-models", label: "Models & Thinking", keywords: "model picker price thinking reasoning custom model enable all disable all show hide" },
          { id: "agent-providers-models-enable-all", label: "Enable all models", keywords: "show every model" },
          { id: "agent-providers-models-disable-all", label: "Disable all models", keywords: "hide every model" },
          { id: "agent-providers-custom", label: "Custom ACP Agents", keywords: "acp stdio argv command", revealedBy: "custom" },
        ],
      },
      {
        id: "agent-settings-presets",
        label: "Preset",
        keywords: "presets harness provider model thinking work mode composer",
        controls: [{ id: "agent-preset-add", label: "Add preset" }],
      },
      {
        id: "agent-settings-model-ignore",
        label: "Model Ignore",
        keywords: "hide exclude filter models providers harnesses glob patterns wildcards",
      },
      {
        id: "agent-settings-run",
        label: "Run",
        keywords: "chat composer messages",
        controls: [
          { id: "chat-settings-send-key-enter", label: "Enter to submit", keywords: "sending send shortcut shift newline" },
          { id: "chat-settings-send-key-ctrl-enter", label: "Ctrl + Enter to submit", keywords: "sending send shortcut cmd control newline" },
          { id: "chat-settings-auto-lists-label", label: "Automatically create and continue lists", keywords: "bullet numbered checklist indent formatting" },
          { id: "chat-settings-spell-check-label", label: "Check spelling in the chat input", keywords: "spellcheck spelling" },
          { id: "chat-settings-appearance-link", label: "Chat appearance", keywords: "text size line spacing column width" },
        ],
      },
      {
        id: "agent-settings-parallel",
        label: "Parallel chats",
        keywords: "concurrent multiple agents same time share folder worktree wait queue",
      },
      {
        id: "agent-settings-worktree",
        label: "Worktree names",
        keywords: "git branch folder draft generate suggest model gateway",
      },
      {
        id: "agent-settings-approval-ask",
        label: "Approval Ask AI",
        keywords: "approval ask ai safe command script model thinking gateway",
      },
      {
        id: "agent-settings-security",
        label: "Security",
        keywords: "permission policy",
        controls: [
          { id: "agent-settings-permission-block", label: "Default permission mode", keywords: "read project ask edit anywhere full access custom policy approve deny" },
          { id: "agent-settings-computer-use-label", label: "Allow agent computer use", keywords: "desktop screenshot click drag mouse keyboard launch program" },
          { id: "agent-settings-security-ask", label: "Always ask", keywords: "deny tool command allow retry", revealedBy: "ask", outline: true },
          ...SECURITY_RULES.map((rule) => ({
            id: `agent-settings-security-rule-${rule.id}`,
            label: rule.label,
            keywords: `${rule.hint} ${rule.tokens.join(" ")} ${rule.group}`,
            group: "ask",
          })),
          { id: "agent-settings-permission-allow", label: "Always allowed", keywords: "permission always allow every project remembered" },
          { id: "agent-settings-policy-block", label: "Policy JSON", keywords: "autoApprove autoDeny escalate defaultAction custom policy" },
        ],
      },
    ],
  },
  {
    id: "decision-models",
    group: "ai",
    label: "Decision Models",
    description: "Manage API keys in your operating system’s credential manager.",
    keywords: "decision models api keys credentials jev typesafe google gemini decisions",
    sections: [
      { id: "decision-jev", label: "Jev", keywords: "typesafe system one api key" },
      { id: "decision-gemini-decisions", label: "Google Gemini Decisions", keywords: "google gemini decisions api key" },
    ],
  },
  {
    id: "aichat",
    group: "ai",
    label: "AI Chat",
    description: "Vercel AI Gateway key and models available in AI Chat, completions and Companion.",
    keywords: "gateway vercel openrouter cloudflare requesty litellm key read only models picker",
    preambleIds: ["ai-chat-settings-intro"],
    sections: [
      {
        id: "ai-chat-settings-provider",
        label: "Provider",
        keywords: "vercel openrouter cloudflare requesty litellm api key token credential manager save test",
        controls: [
          { id: "ai-chat-settings-provider-vercel", label: "Vercel AI Gateway", keywords: "vercel gateway api key token" },
          { id: "ai-chat-settings-provider-openrouter", label: "OpenRouter", keywords: "openrouter api key token" },
          { id: "ai-chat-settings-provider-cloudflare", label: "Cloudflare AI Gateway", keywords: "cloudflare account api key token" },
          { id: "ai-chat-settings-provider-requesty", label: "Requesty", keywords: "requesty eu region api key token" },
          { id: "ai-chat-settings-provider-litellm", label: "LiteLLM", keywords: "litellm proxy base url api key token" },
        ],
      },
      {
        id: "ai-chat-settings-model-ignore",
        label: "Model Ignore",
        keywords: "hide exclude filter models providers gateway glob patterns wildcards",
      },
      {
        id: "ai-chat-settings-presets",
        label: "Presets",
        keywords: "saved model thinking level reasoning effort",
        controls: [{ id: "ai-chat-preset-add", label: "Add preset" }],
      },
      {
        id: "ai-chat-settings-models",
        label: "Gateway models",
        keywords: "visible hidden picker show default model list provider HQ country no training ZDR regional inference capabilities availability",
        controls: [
          { id: "ai-chat-settings-models-enable-all", label: "Enable filtered", keywords: "show every model enable all" },
          { id: "ai-chat-settings-models-disable-all", label: "Disable filtered", keywords: "hide every model disable all" },
          { id: "ai-chat-settings-models-default", label: "Default model", keywords: "selected model picker" },
        ],
      },
    ],
  },
  {
    id: "mcp",
    group: "ai",
    label: "MCP",
    description: "Model Context Protocol servers, auto-discovery from other tools, and JSON import.",
    keywords: "model context protocol tools",
    preambleIds: ["mcp-settings-intro"],
    sections: [
      { id: "mcp-settings-servers", label: "Servers", keywords: "stdio http sse command url headers environment" },
      { id: "mcp-settings-discover", label: "Find servers", keywords: "detect scan discover cursor claude vscode codex gemini" },
      { id: "mcp-settings-import", label: "Import", keywords: "json mcp.json paste" },
    ],
  },
  {
    id: "notifications",
    group: "general",
    label: "Notifications & Alerts",
    description: "Unified sound alerts, Windows desktop notifications, and background quiet rules.",
    keywords: "notifications alerts sound windows background ai chat agents mute test",
    sections: [
      {
        id: "notification-settings-table",
        label: "Alerts",
        keywords: "sound notification windows background agents ai chat",
        controls: [
          { id: "notifications-agent-background", label: "Agents only in the background", keywords: "notification window chat" },
          ...AGENT_ALERT_EVENTS.map((event) => ({ id: `notifications-agent-${event.id}`, label: `Agents ${event.label}`, keywords: `${event.hint} sound notify` })),
          { id: "notifications-ai-chat-background", label: "AI Chat only in the background", keywords: "notification window" },
          { id: "notifications-ai-chat-done", label: "AI Chat Done", keywords: "sound notify reply finished" },
          { id: "notifications-ai-chat-failure", label: "AI Chat Failed", keywords: "sound notify error" },
          { id: "notifications-ai-chat-cancelled", label: "AI Chat Cancelled", keywords: "sound notify stopped" },
        ],
      },
    ],
  },
  {
    id: "browser",
    group: "general",
    label: "Browser",
    description: "Choose where links open and set default zoom levels for pages and DevTools.",
    keywords: "links url zoom",
    preambleIds: ["browser-settings-intro"],
    sections: [
      {
        id: "browser-settings-links",
        label: "Links",
        keywords: "url browser",
        controls: [
          { id: "browser-settings-link-target-internal", label: "Open links in internal browser", keywords: "editor tab" },
          { id: "browser-settings-link-target-default", label: "Open in default browser", keywords: "system external" },
        ],
      },
      {
        id: "browser-settings-zoom",
        label: "Default zoom",
        keywords: "browser scale percentage",
        controls: [
          { id: "browser-settings-zoom-value", label: "Default page zoom", keywords: "scale percent" },
          { id: "browser-settings-devtools-zoom-value", label: "Default DevTools zoom", keywords: "developer tools inspector scale percent" },
        ],
      },
    ],
  },
];

export function filterSettings(input: {
  query: string;
  modifiedOnly: boolean;
  dirty: ReadonlySet<SettingsTabId>;
  dynamic: Readonly<Record<string, readonly SettingsControl[]>>;
}): SettingsFilterResult {
  const tokens = input.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = tokens.length > 0 || input.modifiedOnly;
  if (!filtering) return { filtering: false, categories: SETTINGS_CATEGORIES.map((category) => ({ category, broad: true })), hiddenIds: [] };

  const categories: FilteredCategory[] = [];
  const hiddenIds: string[] = [];
  for (const category of SETTINGS_CATEGORIES) {
    if (input.modifiedOnly && !input.dirty.has(category.id)) continue;
    const categoryHay = hay(category.label, category.keywords);
    const broad = tokens.length === 0 || matches(categoryHay, tokens);
    if (tokens.length > 0) for (const id of category.hideWhileSearchingIds ?? []) hiddenIds.push(id);
    if (!broad) for (const id of category.preambleIds ?? []) hiddenIds.push(id);

    let anySection = false;
    for (const section of category.sections) {
      const controls = [...(section.controls ?? []), ...(input.dynamic[section.id] ?? [])];
      const sectionHay = `${categoryHay} ${hay(section.label, section.keywords)}`;
      const sectionHit = broad || matches(sectionHay, tokens);
      const selfMatched = new Set<string>();
      const frameMatched = new Set<string>();
      const rowMatched = new Set<string>();
      for (const control of controls) {
        if (!matches(`${sectionHay} ${hay(control.label, control.keywords)}`, tokens)) continue;
        selfMatched.add(control.id);
        if (control.revealedBy) frameMatched.add(control.revealedBy);
        if (control.group) rowMatched.add(control.group);
      }
      const visibleControls = controls.filter(
        (control) =>
          sectionHit ||
          selfMatched.has(control.id) ||
          (control.group !== undefined && frameMatched.has(control.group)) ||
          (control.revealedBy !== undefined && (frameMatched.has(control.revealedBy) || rowMatched.has(control.revealedBy))),
      );
      if (!sectionHit && visibleControls.length === 0 && tokens.length > 0) {
        hiddenIds.push(section.id);
        continue;
      }
      anySection = true;
      if (!sectionHit) {
        for (const control of controls) {
          if (!visibleControls.includes(control)) hiddenIds.push(control.id);
        }
      }
    }
    if (anySection || broad) categories.push({ category, broad });
  }
  return { filtering: true, categories, hiddenIds };
}

export function searchSettingsControls(input: {
  query: string;
  modifiedOnly: boolean;
  changedIds: ReadonlySet<string>;
  dirtyTabs: ReadonlySet<SettingsTabId>;
  dynamic: Readonly<Record<string, readonly SettingsControl[]>>;
}): SettingsSearchMatch[] {
  const tokens = input.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results: SettingsSearchMatch[] = [];

  for (const category of SETTINGS_CATEGORIES) {
    const categoryHay = hay(category.label, `${category.keywords ?? ""} ${category.description}`);
    const categoryChanged = input.dirtyTabs.has(category.id) || category.sections.some((section) => input.changedIds.has(section.id));

    for (const section of category.sections) {
      const controls = [...(section.controls ?? []), ...(input.dynamic[section.id] ?? [])];
      const sectionHay = `${categoryHay} ${hay(section.label, section.keywords)}`;
      const sectionChanged = input.changedIds.has(section.id);

      if (controls.length === 0) {
        const isChanged = sectionChanged || (input.dirtyTabs.has(category.id) && tokens.length === 0);
        if (input.modifiedOnly && !isChanged) continue;
        if (tokens.length === 0 || matches(sectionHay, tokens)) {
          results.push({
            key: `${category.id}:${section.id}`,
            categoryId: category.id,
            categoryLabel: category.label,
            categoryGroup: category.group,
            sectionId: section.id,
            sectionLabel: section.label,
            targetId: section.id,
            label: section.label,
            keywords: section.keywords,
            isChanged,
          });
        }
        continue;
      }

      let pushedControl = false;
      for (const control of controls) {
        const controlChanged = input.changedIds.has(control.id);
        if (input.modifiedOnly && !controlChanged) continue;
        const controlHay = `${sectionHay} ${hay(control.label, control.keywords)}`;
        if (tokens.length === 0 || matches(controlHay, tokens)) {
          pushedControl = true;
          results.push({
            key: `${category.id}:${section.id}:${control.id}`,
            categoryId: category.id,
            categoryLabel: category.label,
            categoryGroup: category.group,
            sectionId: section.id,
            sectionLabel: section.label,
            targetId: control.id,
            label: control.label,
            keywords: control.keywords,
            isChanged: controlChanged,
          });
        }
      }

      if (!pushedControl && !input.modifiedOnly && tokens.length > 0 && matches(sectionHay, tokens)) {
        results.push({
          key: `${category.id}:${section.id}`,
          categoryId: category.id,
          categoryLabel: category.label,
          categoryGroup: category.group,
          sectionId: section.id,
          sectionLabel: section.label,
          targetId: section.id,
          label: section.label,
          keywords: section.keywords,
          isChanged: sectionChanged || categoryChanged,
        });
      }
    }
  }

  return results;
}

export function normalizeSettingsTab(id: SettingsTabId): SettingsTabId {
  return id === "agent-providers" || id === "chat" ? "agents" : id;
}

export function categoryById(id: SettingsTabId) {
  const normalized = normalizeSettingsTab(id);
  return SETTINGS_CATEGORIES.find((category) => category.id === normalized);
}

function hay(label: string, keywords?: string) {
  return `${label} ${keywords ?? ""}`.toLowerCase();
}

function matches(haystack: string, tokens: readonly string[]) {
  return tokens.every((token) => haystack.includes(token));
}
