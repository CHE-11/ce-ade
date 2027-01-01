import { useEffect, useState } from "react";
import { useTheme } from "../hooks/useTheme";
import { UpdateControls } from "./CompanionUpdates";
import { notificationPermission } from "../lib/notifications";
import { pushSettings, setPush } from "../lib/push";
import { releaseDate, version } from "../release.json";

export function formatReleaseDate(instant: string) {
  return new Date(instant).toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
    timeZone: "America/Denver", timeZoneName: "short",
  });
}

const released = formatReleaseDate(releaseDate);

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
      <details open>
        <summary>App</summary>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
          <dt className="text-[var(--muted)]">Installed version</dt>
          <dd className="text-right">{version}</dd>
          <dt className="text-[var(--muted)]">Released</dt>
          <dd className="text-right text-balance"><time dateTime={releaseDate}>{released}</time></dd>
        </dl>
        <UpdateControls />
      </details>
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
