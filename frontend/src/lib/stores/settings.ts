import { create } from "zustand";
import type { AgentSettings, AppSettings, CodeRunnerSettings, EditorSettings, LanguageServerConfig, LinkTarget } from "../../../../types/git";
import { DEFAULT_AGENT_ALERTS, normalizeAgentAlerts } from "../agent-alerts";
import { DEFAULT_ALWAYS_ASK, normalizeAlwaysAsk } from "../agent-security";
import { defaultCodeRunner, normalizeCodeRunner } from "../code-runner";
import { appSettings, patchAppSettings } from "../git-client";
import { normalizeLinkTarget } from "../link-target";
import { cleanKeybindings } from "../shortcuts";

/** Matches `default_language_servers` in app_settings.rs. */
export const DEFAULT_LANGUAGE_SERVERS: LanguageServerConfig[] = [
  { id: "typescript", label: "TypeScript / JavaScript", languages: ["typescript", "javascript"], command: ["typescript-language-server", "--stdio"], enabled: true },
  { id: "python", label: "Python (Pyright)", languages: ["python"], command: ["pyright-langserver", "--stdio"], enabled: true },
  { id: "rust", label: "Rust (rust-analyzer)", languages: ["rust"], command: ["rust-analyzer"], enabled: true },
  { id: "go", label: "Go (gopls)", languages: ["go"], command: ["gopls"], enabled: true },
  { id: "clangd", label: "C / C++ (clangd)", languages: ["c", "cpp"], command: ["clangd"], enabled: true },
];

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  fontFamily: "",
  fontSize: 14,
  lineHeight: 0,
  ligatures: true,
  tabSize: 2,
  insertSpaces: true,
  wordWrap: false,
  minimap: false,
  lineNumbers: "on",
  renderWhitespace: "selection",
  stickyScroll: true,
  bracketPairs: true,
  cursorStyle: "line",
  smoothScrolling: true,
  autoSave: "off",
  autoSaveDelay: 1000,
  formatOnSave: false,
  languageServersEnabled: true,
  languageServers: DEFAULT_LANGUAGE_SERVERS,
};

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  defaultAgent: "codex",
  permissionMode: "approve-reads",
  policyJson: "",
  alwaysAsk: [...DEFAULT_ALWAYS_ASK],
  timeoutSecs: 0,
  models: {},
  thinking: {},
  hiddenModels: {},
  modelThinking: {},
  enabledAgents: null,
  agentOrder: [],
  customAgents: [],
  mcpServers: [],
  alerts: DEFAULT_AGENT_ALERTS,
};

type SettingsStore = {
  settings: AppSettings | null;
  editor: EditorSettings;
  codeRunner: CodeRunnerSettings;
  agents: AgentSettings;
  keybindings: Record<string, string>;
  singleProjectOpen: boolean;
  linkTarget: LinkTarget;
  load: () => Promise<AppSettings>;
  apply: (settings: AppSettings) => void;
  saveEditor: (editor: EditorSettings) => Promise<void>;
  saveCodeRunner: (codeRunner: CodeRunnerSettings) => Promise<void>;
  saveAgents: (agents: AgentSettings) => Promise<void>;
  saveKeybindings: (keybindings: Record<string, string>) => Promise<void>;
  saveSingleProjectOpen: (singleProjectOpen: boolean) => Promise<void>;
  saveLinkTarget: (linkTarget: LinkTarget) => Promise<void>;
};

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: null,
  editor: DEFAULT_EDITOR_SETTINGS,
  codeRunner: defaultCodeRunner(),
  agents: DEFAULT_AGENT_SETTINGS,
  keybindings: {},
  singleProjectOpen: false,
  linkTarget: "internal",
  load: async () => {
    const settings = await appSettings();
    get().apply(settings);
    return settings;
  },
  apply: (settings) => {
    set({
      settings,
      editor: { ...DEFAULT_EDITOR_SETTINGS, ...settings.editor },
      codeRunner: normalizeCodeRunner(settings.codeRunner),
      agents: {
        ...DEFAULT_AGENT_SETTINGS,
        ...settings.agents,
        models: settings.agents.models ?? {},
        thinking: settings.agents.thinking ?? {},
        hiddenModels: settings.agents.hiddenModels ?? {},
        modelThinking: settings.agents.modelThinking ?? {},
        enabledAgents: Array.isArray(settings.agents.enabledAgents) ? settings.agents.enabledAgents : null,
        agentOrder: Array.isArray(settings.agents.agentOrder) ? settings.agents.agentOrder : [],
        customAgents: settings.agents.customAgents ?? [],
        mcpServers: settings.agents.mcpServers ?? [],
        alerts: normalizeAgentAlerts(settings.agents.alerts),
        alwaysAsk: normalizeAlwaysAsk(settings.agents.alwaysAsk),
      },
      keybindings: cleanKeybindings(settings.keybindings),
      singleProjectOpen: settings.singleProjectOpen === true,
      linkTarget: normalizeLinkTarget(settings.linkTarget),
    });
  },
  saveEditor: async (editor) => {
    set({ editor });
    await patchAppSettings({ editor });
    await get().load();
  },
  saveCodeRunner: async (codeRunner) => {
    const next = normalizeCodeRunner(codeRunner);
    set({ codeRunner: next });
    await patchAppSettings({ codeRunner: next });
    await get().load();
  },
  saveAgents: async (agents) => {
    set({ agents });
    await patchAppSettings({ agents });
    await get().load();
  },
  saveKeybindings: async (keybindings) => {
    const next = cleanKeybindings(keybindings);
    set({ keybindings: next });
    await patchAppSettings({ keybindings: next });
    await get().load();
  },
  saveSingleProjectOpen: async (singleProjectOpen) => {
    const previous = get().singleProjectOpen;
    set({ singleProjectOpen });
    try {
      await patchAppSettings({ singleProjectOpen });
    } catch (caught) {
      set({ singleProjectOpen: previous });
      throw caught;
    }
    await get().load();
  },
  saveLinkTarget: async (linkTarget) => {
    const previous = get().linkTarget;
    const next = normalizeLinkTarget(linkTarget);
    set({ linkTarget: next });
    try {
      await patchAppSettings({ linkTarget: next });
    } catch (caught) {
      set({ linkTarget: previous });
      throw caught;
    }
    await get().load();
  },
}));
