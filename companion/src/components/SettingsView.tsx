import { useTheme } from "../hooks/useTheme";
import { useEffect, useState } from "react";
import { notificationPermission } from "../lib/notifications";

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
    <div className="notificationSetting">
      <details id="companion-notifications" open>
        <summary id="companion-notifications-title">Notifications</summary>
        <p id="companion-notifications-status" role="status">
          {busy ? "Updating notifications…"
            : unsupported ? "Notifications unavailable. On iPhone, open this app from your Home Screen."
            : permission === "denied" ? "Allow notifications in your browser or device settings."
            : failed ? "Could not update notifications. Reconnect and try again."
            : settings.enabled ? "Chat alerts are on for this desktop. Keep the desktop connected to the relay."
            : !settings.connected ? "Connect to an updated desktop to enable alerts."
            : "Get alerts when shared chats finish, fail, or need your attention."}
        </p>
      </details>
      <button
        id="companion-enable-notifications"
        type="button"
        role="switch"
        aria-labelledby="companion-notifications-title"
        aria-describedby="companion-notifications-status"
        aria-checked={settings.enabled}
        aria-busy={busy}
        disabled={busy || (!settings.enabled && (unsupported || permission === "denied" || !settings.connected))}
        onClick={async () => {
          setBusy(true);
          try {
            await setPush(owner, !settings.enabled);
            setFailed(false);
          } catch { setFailed(true); }
          finally { setPermission(notificationPermission()); setBusy(false); }
        }}
      />
    </div>
  );
}
export function SettingsView({ me }: { me: string }) {
  const [theme, choose] = useTheme();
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
    </>
  );
}
