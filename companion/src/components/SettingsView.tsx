import { LogOut, Monitor } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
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
        <p>Hosted sync · {me}</p>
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
                "Disconnect this device? Local messages, credentials and drafts will be cleared. Desktop history and queued requests will remain.",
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
