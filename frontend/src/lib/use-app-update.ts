import { relaunch } from "@tauri-apps/plugin-process";
import { LazyStore } from "@tauri-apps/plugin-store";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentServiceStatus } from "../../../types/agents";
import { agentServiceStatus } from "./agent-client";
import { appRelease, appVersion } from "./git-client";
import { messageOf } from "./tree";
import { isOnline, subscribeOnline } from "./use-online";
import { secondaryWindow } from "./workspace-state";

const settingsStore = new LazyStore("settings.json");

export type UpdateDialogMode = "update" | "downloading" | "notes" | "current" | "error";

function releaseVersion(value: string) {
  return value.trim().replace(/^v/i, "");
}

async function readSeenRelease() {
  const value = await settingsStore.get<string>("seenRelease");
  return typeof value === "string" && value.trim() ? releaseVersion(value) : null;
}

async function writeSeenRelease(version: string) {
  await settingsStore.set("seenRelease", releaseVersion(version));
  await settingsStore.save();
}

export type UpdateCheck = { at: Date; available?: string; error?: string };

export function useAppUpdate() {
  const [lastCheck, setLastCheck] = useState<UpdateCheck | null>(null);
  const [dialogOwner, setDialogOwner] = useState<string | null>(null);
  const [daemonUpdate, setDaemonUpdate] = useState<{ service: AgentServiceStatus; target: string } | null>(null);
  const [mode, setMode] = useState<UpdateDialogMode>("update");
  const [version, setVersion] = useState("");
  const [notes, setNotes] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const updateRef = useRef<Update | null>(null);
  const notesVersionRef = useRef<string | null>(null);
  const checkingRef = useRef(false);
  const installingRef = useRef(false);
  const checkedOnlineRef = useRef(false);

  // The daemon ships with the app. Check locally even when the release feed is offline.
  useEffect(() => {
    if (secondaryWindow()) return;
    let disposed = false;
    void agentServiceStatus().then(async service => {
      if (disposed || !service.running || !service.outdated || !service.epoch) return;
      const target = releaseVersion(await appVersion());
      if (!disposed && !installingRef.current && service.version !== target) {
        setDaemonUpdate({ service, target });
      }
    }).catch(reason => console.warn("Could not check the agent daemon", messageOf(reason)));
    return () => { disposed = true; };
  }, []);

  const closeUpdate = useCallback(() => {
    const pending = updateRef.current;
    updateRef.current = null;
    if (pending) {
      void pending.close();
    }
  }, []);

  const showRelease = useCallback((next: Update, owner: string) => {
    closeUpdate();
    updateRef.current = next;
    notesVersionRef.current = null;
    setAvailableVersion(releaseVersion(next.version));
    setVersion(releaseVersion(next.version));
    setNotes(next.body?.trim() ?? "");
    setError(null);
    setProgress(null);
    setMode("update");
    setDialogOwner(owner);
  }, [closeUpdate]);

  const showWhatsNew = useCallback(async (current: string) => {
    const seen = await readSeenRelease();
    if (seen === null) {
      await writeSeenRelease(current);
      return;
    }
    if (seen === current) {
      return;
    }
    const release = await appRelease();
    if (releaseVersion(release.version) !== current) {
      return;
    }
    closeUpdate();
    notesVersionRef.current = current;
    setVersion(current);
    setNotes(release.notes.trim());
    setError(null);
    setProgress(null);
    setMode("notes");
    setDialogOwner("main");
  }, [closeUpdate]);

  const checkForUpdate = useCallback(async (manual: boolean, owner = "main") => {
    if (import.meta.env.DEV) {
      if (manual) {
        closeUpdate();
        notesVersionRef.current = null;
        setError("Updates run from an installed build.");
        setMode("error");
        setDialogOwner(owner);
      }
      return;
    }
    if (!isOnline()) {
      if (manual) {
        closeUpdate();
        notesVersionRef.current = null;
        setError("You're offline. Connect to the internet to check for updates.");
        setMode("error");
        setDialogOwner(owner);
      }
      return;
    }
    if (checkingRef.current || installingRef.current) {
      return;
    }
    checkedOnlineRef.current = true;
    checkingRef.current = true;
    setChecking(true);
    try {
      const next = await check().catch((reason) => {
        setLastCheck({ at: new Date(), error: messageOf(reason) });
        throw reason;
      });
      setLastCheck({ at: new Date(), available: next?.version });
      if (next) {
        if ((await readSeenRelease()) === null) {
          await writeSeenRelease(releaseVersion(next.currentVersion));
        }
        showRelease(next, owner);
        return;
      }
      setAvailableVersion(null);
      const current = releaseVersion(await appVersion());
      if (manual) {
        closeUpdate();
        notesVersionRef.current = null;
        setVersion(current);
        setError(null);
        setMode("current");
        setDialogOwner(owner);
        return;
      }
      await showWhatsNew(current);
    } catch (caught) {
      if (manual) {
        closeUpdate();
        notesVersionRef.current = null;
        setError(messageOf(caught));
        setMode("error");
        setDialogOwner(owner);
      }
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }, [closeUpdate, showRelease, showWhatsNew]);

  useEffect(() => {
    if (isOnline()) {
      void checkForUpdate(false);
    }
    return subscribeOnline((online) => {
      if (online && !checkedOnlineRef.current) {
        void checkForUpdate(false);
      }
    });
  }, [checkForUpdate]);

  const install = useCallback(async () => {
    const pending = updateRef.current;
    if (!pending || installingRef.current) {
      return;
    }
    installingRef.current = true;
    setMode("downloading");
    setError(null);
    setProgress(null);
    let downloaded = 0;
    let total = 0;
    try {
      await pending.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
          downloaded = 0;
          setProgress(total > 0 ? 0 : null);
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (total > 0) {
            setProgress(Math.min(100, Math.round((downloaded / total) * 100)));
          }
        }
      }, { restartAfterInstall: true });
      await relaunch();
    } catch (caught) {
      installingRef.current = false;
      setError(messageOf(caught));
      setMode("error");
    }
  }, []);

  const dismiss = useCallback(() => {
    if (installingRef.current) {
      return;
    }
    const seen = notesVersionRef.current;
    if (mode === "notes" && seen) {
      notesVersionRef.current = null;
      void writeSeenRelease(seen);
    }
    setDialogOwner(null);
  }, [mode]);

  const showPending = useCallback(() => {
    const owner = "main";
    if (installingRef.current) {
      setDialogOwner(owner);
      return;
    }
    if (availableVersion && updateRef.current) {
      setMode("update");
      setError(null);
      setDialogOwner(owner);
    }
  }, [availableVersion]);

  const settingsDialog = useMemo(() => dialogOwner && dialogOwner !== "main"
    ? { owner: dialogOwner, mode, version, notes, progress, error }
    : null, [dialogOwner, mode, version, notes, progress, error]);

  return {
    open: dialogOwner === "main" && !daemonUpdate,
    daemonUpdate,
    dismissDaemonUpdate: () => setDaemonUpdate(null),
    settingsDialog,
    mode,
    version,
    notes,
    progress,
    error,
    availableVersion,
    checking,
    lastCheck,
    installing: mode === "downloading",
    checkForUpdate: (owner?: string) => checkForUpdate(true, owner),
    install,
    dismiss,
    showPending,
  };
}
