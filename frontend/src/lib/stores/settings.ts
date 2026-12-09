import { create } from "zustand";
import type { AgentSettings, AppSettings, EditorSettings } from "../../../../types/git";
import { appSettings, patchAppSettings } from "../git-client";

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
  customAgents: [],
};

type SettingsStore = {
  settings: AppSettings | null;
  editor: EditorSettings;
  agents: AgentSettings;
  load: () => Promise<AppSettings>;
  apply: (settings: AppSettings) => void;
  saveEditor: (editor: EditorSettings) => Promise<void>;
  saveAgents: (agents: AgentSettings) => Promise<void>;
};

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: null,
  editor: DEFAULT_EDITOR_SETTINGS,
  agents: DEFAULT_AGENT_SETTINGS,
  load: async () => {
    const settings = await appSettings();
    get().apply(settings);
    return settings;
  },
  apply: (settings) => {
    set({
      settings,
      editor: { ...DEFAULT_EDITOR_SETTINGS, ...settings.editor },
      agents: { ...DEFAULT_AGENT_SETTINGS, ...settings.agents },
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
}));
