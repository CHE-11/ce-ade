import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { changeConnect, connectShown, followConnect, useConnect } from "@/lib/stores/connect";
import { useLayout } from "@/lib/stores/layout";
import { dismissToast, showToast } from "@/lib/stores/toasts";

/** Follows the daemon in the main window, also while no Connect panel is open. */
export function ConnectRuntime() {
  return getCurrentWindow().label === "main" ? <Runtime/> : null;
}

function Runtime() {
  useEffect(followConnect, []);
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
