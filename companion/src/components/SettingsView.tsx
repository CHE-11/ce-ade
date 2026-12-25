import { LogOut, Monitor } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { useEffect, useState } from "react";
import { notificationPermission } from "../lib/notifications";
import { useConfirm } from "./ConfirmDialog";

import { pushSettings, setPush } from "../lib/push";

function NotificationSettings({ owner }: { owner: string }) {
  const [settings, update] = useState(() => pushSettings(owner));
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState(notificationPermission);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = () => {
      setPermission(notificationPermission());
      update(pushSettings(owner));
    };
    window.addEventListener("push-settings", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("push-settings", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [owner]);
  const unsupported = permission === "unsupported" || !("PushManager" in window);
  return (
    <details id="companion-notifications" open>
      <summary id="companion-notifications-title">Notifications</summary>
      <p id="companion-notifications-status" role="status">
        {unsupported ? "Notifications unavailable. On iPhone, open this app from your Home Screen."
          : permission === "denied" ? "Allow notifications in your browser or device settings."
          : failed ? "Could not update notifications. Reconnect and try again."
          : settings.enabled ? "Chat alerts are on for this desktop. Keep the desktop connected to the relay."
          : !settings.connected ? "Connect to an updated desktop to enable alerts."
          : "Get alerts when shared chats finish, fail, or need your attention."}
      </p>
      {(settings.enabled || (!unsupported && permission !== "denied")) &&
        <button id="companion-enable-notifications" disabled={busy || (!settings.enabled && !settings.connected)}
          onClick={async () => {
            setBusy(true);
            try {
              await setPush(owner, !settings.enabled);
              setFailed(false);
            } catch { setFailed(true); }
            finally { setPermission(notificationPermission()); setBusy(false); }
          }}>{busy ? "Updating…" : settings.enabled ? "Disable notifications" : "Enable notifications"}</button>}
    </details>
  );
}
export function SettingsView({
  devices,
  disconnect,
  error,
  me,
}: {
  devices: string[];
  disconnect: () => void;
  error: string;
  me: string;
}) {
  const [theme, choose] = useTheme();
  const confirm = useConfirm();
  return (
    <>
      <header>
        <h1>Settings</h1>
      </header>
      {me.length === 64 && <NotificationSettings key={me} owner={me} />}
      <details open>
        <summary>Appearance</summary>
        <div className="choices">
          {(["system", "light", "dark"] as const).map((option) => (
            <button key={option} aria-pressed={theme === option} onClick={() => choose(option)}>
              {option}
            </button>
          ))}
        </div>
      </details>
      <details open>
        <summary>Connection</summary>
        <p>{me.length===64 ? "Relay · "+location.host : "Hosted sync · " + me}</p>
        <p>{error ? "Reconnecting…" : "Connected to server"}</p>
        {devices.map((device) => (
          <div className="device" key={device}>
            <Monitor size={16} />
            {device}
          </div>
        ))}
        <button
          className="danger secondary"
          onClick={() => {
            void confirm(
              me.length===64
                ? {
                    title: "Disconnect and return to My computers?",
                    confirmLabel: "Disconnect",
                    danger: true,
                  }
                : {
                    title: "Disconnect this device?",
                    description: "Local messages, credentials and drafts will be cleared. Desktop history will remain.",
                    confirmLabel: "Disconnect",
                    danger: true,
                  },
            ).then((ok) => {
              if (ok) disconnect();
            });
          }}
        >
          <LogOut size={17} /> Disconnect
        </button>
      </details>
    </>
  );
}
