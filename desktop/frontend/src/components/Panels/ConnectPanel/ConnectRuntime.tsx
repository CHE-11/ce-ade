import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { changeConnect, connectShown, followConnect, localProjectPaths, useConnect } from "@/lib/stores/connect";
import { useProjects } from "@/lib/stores/projects";
import { useLayout } from "@/lib/stores/layout";
import { dismissToast, showToast } from "@/lib/stores/toasts";

/** Follows the daemon in the main window, also while no Connect panel is open. */
export function ConnectRuntime() {
  return getCurrentWindow().label === "main" ? <Runtime/> : null;
}

/** Follow local membership even while the Connect panel is closed. Serialize updates
 * so an older snapshot cannot restore a project removed by a later one. */
function useSharedProjects() {
  const enabled = useConnect(state => state.view?.shareAll);
  const paths = useProjects(useShallow(state => enabled && state.loaded ? localProjectPaths(state.projects) : null));
  const pending = useRef(Promise.resolve());
  useEffect(() => {
    if (paths === null) {
      useConnect.setState({ projectSyncError: "" });
      return;
    }
    const localProjects = paths;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    function sync() {
      pending.current = pending.current.then(async () => {
        if (stopped) return;
        const problem = await changeConnect({ action: "syncProjects", localProjects });
        if (stopped) return;
        useConnect.setState({ projectSyncError: problem });
        if (problem) retry = setTimeout(sync, 5000);
      });
    }
    sync();
    return () => { stopped = true; clearTimeout(retry); };
  }, [paths]);
}

function Runtime() {
  useEffect(followConnect, []);
  useSharedProjects();
  const request = useConnect(state => state.view?.request);
  const joined = useConnect(state => state.view?.joining?.device);
  const remote = useConnect(state => state.view?.devices.find(device => device.id === state.remote && device.role === "agent"));
  const match = request?.match, name = request?.name;
  useEffect(() => {
    if (!match || connectShown()) return;
    const id = showToast({
      id: "connect-request", title: name + " wants to control this computer", duration: null,
      message: "Allow it only if you started this. Its code is " + match + ".",
      action: { label: "Review", onClick: () => useLayout.getState().showTool("connect") },
    });
    return () => dismissToast(id);
  }, [match, name]);
  useEffect(() => {
    if (!joined) return;
    // Pairing was the way to this computer, so continue there.
    useConnect.setState({ remote: joined });
    void changeConnect({ action: "cancelJoin" });
  }, [joined]);
  useEffect(() => {
    if (remote) useLayout.getState().showTool("projects");
  }, [remote?.id]);
  return null;
}
