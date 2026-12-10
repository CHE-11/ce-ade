import { create } from "zustand";
import type { AgentSettings, AppSettings, EditorSettings } from "../../../../types/git";
import { DEFAULT_AGENT_ALERTS, normalizeAgentAlerts } from "../agent-alerts";
import { appSettings, patchAppSettings } from "../git-client";
import { cleanKeybindings } from "../shortcuts";

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  fontFamily: "",
  fontSize: 13,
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
};

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  defaultAgent: "codex",
  permissionMode: "approve-reads",
  policyJson: "",
  timeoutSecs: 0,
  models: {},
  thinking: {},
  enabledAgents: null,
  agentOrder: [],
  customAgents: [],
  mcpServers: [],
  alerts: DEFAULT_AGENT_ALERTS,
};

type SettingsStore = {
  settings: AppSettings | null;
  editor: EditorSettings;
  agents: AgentSettings;
  keybindings: Record<string, string>;
  load: () => Promise<AppSettings>;
  apply: (settings: AppSettings) => void;
  saveEditor: (editor: EditorSettings) => Promise<void>;
  saveAgents: (agents: AgentSettings) => Promise<void>;
  saveKeybindings: (keybindings: Record<string, string>) => Promise<void>;
};

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: null,
  editor: DEFAULT_EDITOR_SETTINGS,
  agents: DEFAULT_AGENT_SETTINGS,
  keybindings: {},
  load: async () => {
    const settings = await appSettings();
    get().apply(settings);
    return settings;
  },
  apply: (settings) => {
    set({
      settings,
      editor: { ...DEFAULT_EDITOR_SETTINGS, ...settings.editor },
      agents: {
        ...DEFAULT_AGENT_SETTINGS,
        ...settings.agents,
        models: settings.agents.models ?? {},
        thinking: settings.agents.thinking ?? {},
        enabledAgents: Array.isArray(settings.agents.enabledAgents) ? settings.agents.enabledAgents : null,
        agentOrder: Array.isArray(settings.agents.agentOrder) ? settings.agents.agentOrder : [],
        customAgents: settings.agents.customAgents ?? [],
        mcpServers: settings.agents.mcpServers ?? [],
        alerts: normalizeAgentAlerts(settings.agents.alerts),
      },
      keybindings: cleanKeybindings(settings.keybindings),
    });
  },
  saveEditor: async (editor) => {
    set({ editor });
    await patchAppSettings({ editor });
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
}));
