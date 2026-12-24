import { LogOut, Monitor } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { useEffect, useState } from "react";
import { notificationPermission } from "../lib/notifications";

function NotificationSettings() {
  const [permission, setPermission] = useState(notificationPermission);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = () => setPermission(notificationPermission());
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  return (
    <details id="companion-notifications" open>
      <summary id="companion-notifications-title">Notifications</summary>
      <p id="companion-notifications-status" role="status">
        {permission === "unsupported" ? "Notifications unavailable. On iPhone, open this app from your Home Screen."
          : permission === "denied" ? "Allow notifications in your browser or device settings."
          : permission === "granted" ? "Ready for test notifications while connected."
          : failed ? "Permission unavailable. Check your browser settings and try again."
          : "Allow test notifications from connected desktops."}
      </p>
      {permission === "default" && <button id="companion-enable-notifications" onClick={async () => {
        try {
          setPermission(await Notification.requestPermission());
          setFailed(false);
        } catch { setFailed(true); }
      }}>Enable notifications</button>}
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
  return (
    <>
      <h1>Settings</h1>
      {me.length === 64 && <NotificationSettings />}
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
            if (
              confirm(
                me.length===64 ? "Disconnect and return to My computers?" : "Disconnect this device? Local messages, credentials and drafts will be cleared. Desktop history will remain.",
              )
            )
              disconnect();
          }}
        >
          <LogOut size={17} /> Disconnect
        </button>
      </details>
    </>
  );
}
