import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef } from "react";
import type { AppSettings } from "../../../types/git";
import { appSettings, openModesWindow } from "./git-client";
import { receiveModelUpdate, type ModelUpdate } from "./stores/agent-catalog";
import { useEditor } from "./stores/editor";
import { useSettings } from "./stores/settings";
import { messageOf } from "./tree";

export type ModesContext = {
  navigation: number;
  modeId?: string;
};

export type ModesHostMessage =
  | { kind: "context"; context: ModesContext }
  | { kind: "refresh" };

export type ModesAction =
  | ModelUpdate
  | { kind: "ready" | "saved" };

type Host = {
  onSaved: (settings: AppSettings) => void;
  report: (message: string) => void;
};

export function useModesWindow(host: Host) {
  const current = useRef(host);
  current.current = host;
  const request = useEditor((state) => state.modesRequest);
  const channel = useRef<BroadcastChannel | null>(null);
  const navigation = useRef(0);
  const ignoreNextAgents = useRef(false);

  const sendContext = () => {
    const modeId = useEditor.getState().modesRequest?.modeId;
    channel.current?.postMessage({
      kind: "context",
      context: { navigation: navigation.current, modeId },
    } satisfies ModesHostMessage);
  };

  useEffect(() => {
    const owner = getCurrentWindow();
    const bus = new BroadcastChannel(`modes-${owner.label}`);
    channel.current = bus;
    let revision = 0;

    bus.onmessage = ({ data }: MessageEvent<ModesAction>) => {
      switch (data.kind) {
        case "ready":
          sendContext();
          return;
        case "modelCatalog":
        case "modelProbe":
          receiveModelUpdate(data);
          return;
        case "saved": {
          const next = ++revision;
          void appSettings()
            .then((settings) => {
              if (next !== revision) return;
              ignoreNextAgents.current = true;
              current.current.onSaved(settings);
            })
            .catch((error) => current.current.report(messageOf(error)));
          return;
        }
      }
    };

    const unsubscribe = useSettings.subscribe((state, previous) => {
      if (state.agents === previous.agents) return;
      if (ignoreNextAgents.current) {
        ignoreNextAgents.current = false;
        return;
      }
      bus.postMessage({ kind: "refresh" } satisfies ModesHostMessage);
    });

    return () => {
      revision++;
      unsubscribe();
      channel.current = null;
      bus.close();
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    navigation.current++;
    void openModesWindow()
      .then(sendContext)
      .catch((error) => current.current.report(messageOf(error)));
  }, [request]);
}
