import { getCurrentWindow } from "@tauri-apps/api/window";
import { createContext, useEffect, useRef } from "react";
import type { AppSettings } from "../../../types/git";
import { appSettings, openSettingsWindow } from "./git-client";
import { openAppLink } from "./open-link";
import { useLayout } from "./stores/layout";
import { useEditor, type SettingsRequest } from "./stores/editor";
import { messageOf } from "./tree";
import type { UpdateCheck } from "./use-app-update";

export type SettingsContext = {
  request: SettingsRequest;
  navigation: number;
  project: string | null;
  selectedPrompt: number;
  lastCheck: UpdateCheck | null;
  checkingUpdates: boolean;
};

type Host = Omit<SettingsContext, "request" | "navigation"> & {
  onSaved: (settings: AppSettings) => void;
  onAiSaved: () => void;
  onCheck: () => void;
  report: (message: string) => void;
};

export type SettingsAction =
  | { kind: "ready" | "saved" | "ai" | "check" | "plugins" | "companion" | "transcript" }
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
    const { project, selectedPrompt, lastCheck, checkingUpdates } = current.current;
    const request = useEditor.getState().settingsRequest ?? { kind: "settings", section: "app" };
    channel.current?.postMessage({ navigation: navigation.current, request, project, selectedPrompt, lastCheck, checkingUpdates } satisfies SettingsContext);
  };

  useEffect(() => {
    const owner = getCurrentWindow();
    const bus = new BroadcastChannel(`settings-${owner.label}`);
    channel.current = bus;
    let revision = 0;
    bus.onmessage = ({ data }: MessageEvent<SettingsAction>) => {
      switch (data.kind) {
        case "ready": return send();
        case "check": return current.current.onCheck();
        case "ai": return current.current.onAiSaved();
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
        case "plugins":
        case "companion": useLayout.getState().showTool(data.kind); break;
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

  useEffect(send, [host.project, host.selectedPrompt, host.checkingUpdates, host.lastCheck]);
}
