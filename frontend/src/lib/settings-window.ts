import { getCurrentWindow } from "@tauri-apps/api/window";
import { createContext, useEffect, useRef } from "react";
import type { AppSettings } from "../../../types/git";
import { appSettings, openSettingsWindow } from "./git-client";
import { openAppLink } from "./open-link";
import { useLayout } from "./stores/layout";
import { usePlugins } from "./stores/plugins";
import { receiveModelUpdate, type ModelUpdate } from "./stores/agent-catalog";
import { useEditor, type SettingsRequest } from "./stores/editor";
import { messageOf } from "./tree";
import type { UpdateCheck, useAppUpdate } from "./use-app-update";

export type SettingsContext = {
  request: SettingsRequest;
  navigation: number;
  project: string | null;
  selectedPrompt: number;
  lastCheck: UpdateCheck | null;
  checkingUpdates: boolean;
  settingsDialog: ReturnType<typeof useAppUpdate>["settingsDialog"];
};

type Host = Omit<SettingsContext, "request" | "navigation"> & {
  onSaved: (settings: AppSettings) => void;
  onAiSaved: () => void;
  onCheck: (owner: string) => void;
  onDismissUpdate: () => void;
  onInstallUpdate: () => void;
  report: (message: string) => void;
};

export type SettingsAction =
  | ModelUpdate
  | { kind: "ready" | "saved" | "ai" | "plugins" | "connect" | "transcript" | "daemonTest" }
  | { kind: "check" | "dismissUpdate" | "installUpdate"; owner: string }
  | { kind: "file"; path: string }
  | { kind: "link"; url: string };

export const SettingsActions = createContext<(action: SettingsAction) => void>(() => {});

export function useSettingsWindow(host: Host) {
  const current = useRef(host);
  current.current = host;
  const request = useEditor(state => state.settingsRequest);
  const channel = useRef<BroadcastChannel | null>(null);
  const navigation = useRef(0);
  const send = () => {
    const { project, selectedPrompt, lastCheck, checkingUpdates, settingsDialog } = current.current;
    const request = useEditor.getState().settingsRequest ?? { kind: "settings", section: "app" };
    channel.current?.postMessage({ navigation: navigation.current, request, project, selectedPrompt, lastCheck, checkingUpdates, settingsDialog } satisfies SettingsContext);
  };

  useEffect(() => {
    const owner = getCurrentWindow();
    const bus = new BroadcastChannel(`settings-${owner.label}`);
    channel.current = bus;
    let revision = 0;
    bus.onmessage = ({ data }: MessageEvent<SettingsAction>) => {
      switch (data.kind) {
        case "ready": return send();
        case "check": return current.current.onCheck(data.owner);
        case "dismissUpdate":
        case "installUpdate":
          if (current.current.settingsDialog?.owner !== data.owner) return;
          return data.kind === "installUpdate" ? current.current.onInstallUpdate() : current.current.onDismissUpdate();
        case "ai": return current.current.onAiSaved();
        case "modelCatalog":
        case "modelProbe": return receiveModelUpdate(data);
        case "saved": {
          const next = ++revision;
          void appSettings().then(settings => {
            if (next === revision) current.current.onSaved(settings);
          }).catch(error => current.current.report(messageOf(error)));
          return;
        }
        case "transcript":
          window.dispatchEvent(new Event("transcript-settings-changed"));
          return;
        case "daemonTest":
          useLayout.getState().update({ logsTab: "daemonTest" });
          useLayout.getState().showTool("logs");
          break;
        case "plugins":
          usePlugins.getState().setPanelView("plugins");
          useLayout.getState().showTool("skills");
          break;
        case "connect": useLayout.getState().showTool(data.kind); break;
        case "file": useEditor.getState().openFile(data.path); break;
        case "link":
          void openAppLink(data.url).catch(error => current.current.report(messageOf(error)));
          break;
        default: return;
      }
      void owner.setFocus().catch(error => current.current.report(messageOf(error)));
    };
    return () => {
      revision++;
      channel.current = null;
      bus.close();
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    // A newly created window requests context when ready. Existing windows receive it here.
    navigation.current++;
    void openSettingsWindow().then(send).catch(error => current.current.report(messageOf(error)));
  }, [request]);

  useEffect(send, [host.project, host.selectedPrompt, host.checkingUpdates, host.lastCheck, host.settingsDialog]);
}
