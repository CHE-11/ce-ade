import { Bell, BellOff, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import type { AgentAlertRule, AgentAlerts, AgentSoundId, AiChatAlertRule, AiChatAlerts, AiChatSettings as AiChatSettingsData } from "../../../../types/git";
import {
  AGENT_ALERT_EVENTS,
  AGENT_SOUNDS,
  DEFAULT_AGENT_ALERTS,
  allowNotifications,
  isAgentSound,
  normalizeAgentAlerts,
  notificationPermission,
  playAgentSound,
  sendAgentNotification,
  type NotificationPermission,
} from "../../lib/agent-alerts";
import { cn } from "../../lib/cn";
import { DEFAULT_AI_CHAT_SETTINGS } from "../../lib/stores/settings";
import { Button } from "../Button";
import type { AgentSettingsDraft } from "./AgentSettings";
import { ChangedMark, useChangedClass } from "./setting-changed";

type NotificationsSettingsProps = {
  busy: boolean;
  agentDraft: AgentSettingsDraft;
  aiChatValue: AiChatSettingsData;
  onAgentAlertsChange: (alerts: AgentSettingsDraft["alerts"]) => void;
  onAiChatChange: (next: AiChatSettingsData) => void;
};

const AI_CHAT_ALERT_EVENTS: { id: keyof Omit<AiChatAlerts, "whenBackground">; label: string; hint: string }[] = [
  { id: "done", label: "Done", hint: "The reply finished." },
  { id: "failure", label: "Failed", hint: "The reply stopped with an error." },
  { id: "cancelled", label: "Cancelled", hint: "The reply was stopped." },
];

const selectClass =
  "h-7 w-28 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const headerClass = "border-b border-zinc-800 px-2 py-1.5 text-left text-[11px] font-semibold tracking-wide text-zinc-500 uppercase";

export const NotificationsSettings = memo(function NotificationsSettings({
  busy,
  agentDraft,
  aiChatValue,
  onAgentAlertsChange,
  onAiChatChange,
}: NotificationsSettingsProps) {
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const mounted = useRef(true);
  const agentAlerts = normalizeAgentAlerts(agentDraft.alerts);
  const aiChatAlerts = aiChatValue.alerts ?? DEFAULT_AI_CHAT_SETTINGS.alerts;
  const agentBackgroundChanged = useChangedClass("notifications-agent-background");
  const aiChatBackgroundChanged = useChangedClass("notifications-ai-chat-background");

  useEffect(() => {
    mounted.current = true;
    void notificationPermission().then((value) => {
      if (mounted.current) setPermission(value);
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  const ensureNotifyPermission = (enabled: boolean) => {
    if (!enabled) return;
    void allowNotifications().then((next) => {
      if (!mounted.current) return;
      setPermission(next);
      if (next === "denied") {
        setNote("Windows blocked notifications. Allow ce-ade under System > Notifications.");
      }
    });
  };

  const setAgentRule = (id: keyof Omit<AgentAlerts, "whenBackground">, patch: Partial<AgentAlertRule>) => {
    onAgentAlertsChange({ ...agentAlerts, [id]: { ...agentAlerts[id], ...patch } });
  };

  const setAiChatRule = (id: keyof Omit<AiChatAlerts, "whenBackground">, patch: Partial<AiChatAlertRule>) => {
    onAiChatChange({
      ...aiChatValue,
      alerts: { ...aiChatAlerts, [id]: { ...aiChatAlerts[id], ...patch } },
    });
  };

  const muteAllSounds = () => {
    const nextAgent = { ...agentAlerts };
    for (const event of AGENT_ALERT_EVENTS) {
      nextAgent[event.id] = { ...nextAgent[event.id], sound: "none" };
    }
    onAgentAlertsChange(nextAgent);
    onAiChatChange({
      ...aiChatValue,
      alerts: {
        ...aiChatAlerts,
        done: { ...aiChatAlerts.done, sound: "none" },
        failure: { ...aiChatAlerts.failure, sound: "none" },
        cancelled: { ...aiChatAlerts.cancelled, sound: "none" },
      },
    });
    setNote("All alert sounds muted.");
  };

  const resetDefaults = () => {
    onAgentAlertsChange(DEFAULT_AGENT_ALERTS);
    onAiChatChange({
      ...aiChatValue,
      alerts: DEFAULT_AI_CHAT_SETTINGS.alerts,
    });
    setNote("Restored default notification settings.");
  };

  return (
    <div id="settings-panel-notifications" role="tabpanel" aria-labelledby="settings-tab-notifications" className="mt-4 flex flex-col gap-4">
      <div id="notifications-toolbar" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
        <div id="notifications-permission" className="flex items-center gap-2 text-xs">
          {permission === "denied" ? (
            <BellOff id="notifications-permission-blocked-icon" size={14} className="text-amber-300" />
          ) : (
            <Bell id="notifications-permission-icon" size={14} className={permission === "granted" ? "text-emerald-400" : "text-zinc-400"} />
          )}
          <span id="notifications-permission-label" className="text-zinc-400">
            Windows notifications:
          </span>
          <span
            id="notifications-permission-value"
            className={cn(
              "font-medium",
              permission === "granted" ? "text-emerald-400" : permission === "denied" ? "text-amber-300" : "text-zinc-200",
            )}
          >
            {permission === "granted" ? "Allowed" : permission === "denied" ? "Blocked" : "Not requested"}
          </span>
        </div>

        <div id="notifications-toolbar-actions" className="flex flex-wrap items-center gap-2">
          <Button
            id="notifications-test-btn"
            size="xs"
            type="button"
            disabled={busy}
            onClick={() => {
              setNote(null);
              void sendAgentNotification("ce-ade", "Desktop notifications are working.")
                .then((next) => {
                  if (!mounted.current) return;
                  setPermission(next);
                  setNote(
                    next === "granted"
                      ? "Sent a test notification."
                      : "Windows blocked notifications. Allow ce-ade under System > Notifications.",
                  );
                })
                .catch(() => {
                  if (mounted.current) setNote("Windows could not show a notification.");
                });
            }}
          >
            <Bell id="notifications-test-btn-icon" size={12} />
            Test notification
          </Button>
          <Button id="notifications-mute-all-btn" size="xs" variant="outline" type="button" disabled={busy} onClick={muteAllSounds}>
            <VolumeX id="notifications-mute-all-btn-icon" size={12} />
            Mute all sounds
          </Button>
          <Button id="notifications-reset-btn" size="xs" variant="ghost" type="button" disabled={busy} onClick={resetDefaults}>
            <RotateCcw id="notifications-reset-btn-icon" size={12} />
            Reset defaults
          </Button>
        </div>
      </div>

      {note ? (
        <p id="notifications-status-note" className="text-xs text-amber-200" role="status">
          {note}
        </p>
      ) : null}

      <section id="notification-settings-panel" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="notification-settings-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          <ChangedMark id="notification-settings-table" />
          Alerts
        </h3>
        <p id="notification-settings-hint" className="mt-1 text-xs text-zinc-500">
          Choose a sound and Windows notification for agent turns and AI Chat replies. Approval alerts fire while the agent is still running.
        </p>
        <div id="notification-settings-table-wrap" className="mt-3 overflow-x-auto rounded-md border border-zinc-800">
          <table id="notification-settings-table" className="w-full border-collapse text-left">
            <caption id="notification-settings-table-caption" className="sr-only">
              Notification and alert settings
            </caption>
            <thead id="notification-settings-table-head">
              <tr id="notification-settings-table-header-row">
                <th id="notification-settings-col-source" scope="col" className={headerClass}>
                  Source
                </th>
                <th id="notification-settings-col-event" scope="col" className={headerClass}>
                  Event
                </th>
                <th id="notification-settings-col-sound" scope="col" className={headerClass}>
                  Sound
                </th>
                <th id="notification-settings-col-preview" scope="col" className={headerClass}>
                  <span id="notification-settings-col-preview-label" className="sr-only">
                    Preview
                  </span>
                </th>
                <th id="notification-settings-col-notify" scope="col" className={headerClass}>
                  Notify
                </th>
              </tr>
            </thead>
            <tbody id="notifications-agent-alerts">
              <tr id="notifications-agent-alerts-header">
                <th id="notifications-agent-alerts-heading" colSpan={5} scope="colgroup" className="bg-zinc-900/50 px-2 py-1 text-left text-[11px] font-medium text-zinc-400">
                  Agents
                </th>
              </tr>
              <tr id="notifications-agent-background" className={cn("border-b border-zinc-800/80", agentBackgroundChanged)}>
                <td id="notifications-agent-background-source" className="px-2 py-1.5 align-middle text-xs text-zinc-400">
                  Agents
                </td>
                <td id="notifications-agent-background-event" colSpan={3} className="px-2 py-1.5 align-middle">
                  <label id="notifications-agent-background-label" htmlFor="notifications-agent-background-input" className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                    <input
                      id="notifications-agent-background-input"
                      type="checkbox"
                      checked={agentAlerts.whenBackground}
                      disabled={busy}
                      onChange={(event) => onAgentAlertsChange({ ...agentAlerts, whenBackground: event.target.checked })}
                      className="size-3.5 shrink-0 accent-sky-500"
                    />
                    <span id="notifications-agent-background-text">Only when this window is in the background, or the chat is not on screen</span>
                  </label>
                </td>
                <td id="notifications-agent-background-notify" className="px-2 py-1.5 align-middle text-xs text-zinc-600">
                  —
                </td>
              </tr>
              {AGENT_ALERT_EVENTS.map((event) => {
                const rule = agentAlerts[event.id];
                return (
                  <AlertRow
                    key={`agent-${event.id}`}
                    id={`notifications-agent-${event.id}`}
                    source="Agents"
                    label={event.label}
                    hint={event.hint}
                    sound={rule.sound}
                    notify={rule.notify}
                    busy={busy}
                    onSound={(sound) => setAgentRule(event.id, { sound })}
                    onNotify={(notify) => {
                      setAgentRule(event.id, { notify });
                      ensureNotifyPermission(notify);
                    }}
                  />
                );
              })}
            </tbody>
            <tbody id="notifications-ai-chat-alerts">
              <tr id="notifications-ai-chat-alerts-header">
                <th id="notifications-ai-chat-alerts-heading" colSpan={5} scope="colgroup" className="bg-zinc-900/50 px-2 py-1 text-left text-[11px] font-medium text-zinc-400">
                  AI Chat
                </th>
              </tr>
              <tr id="notifications-ai-chat-background" className={cn("border-b border-zinc-800/80", aiChatBackgroundChanged)}>
                <td id="notifications-ai-chat-background-source" className="px-2 py-1.5 align-middle text-xs text-zinc-400">
                  AI Chat
                </td>
                <td id="notifications-ai-chat-background-event" colSpan={3} className="px-2 py-1.5 align-middle">
                  <label id="notifications-ai-chat-background-label" htmlFor="notifications-ai-chat-background-input" className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                    <input
                      id="notifications-ai-chat-background-input"
                      type="checkbox"
                      checked={aiChatAlerts.whenBackground}
                      disabled={busy}
                      onChange={(event) =>
                        onAiChatChange({
                          ...aiChatValue,
                          alerts: { ...aiChatAlerts, whenBackground: event.target.checked },
                        })
                      }
                      className="size-3.5 shrink-0 accent-sky-500"
                    />
                    <span id="notifications-ai-chat-background-text">Only alert when the window is in the background or AI Chat is hidden</span>
                  </label>
                </td>
                <td id="notifications-ai-chat-background-notify" className="px-2 py-1.5 align-middle text-xs text-zinc-600">
                  —
                </td>
              </tr>
              {AI_CHAT_ALERT_EVENTS.map((event) => {
                const rule = aiChatAlerts[event.id];
                return (
                  <AlertRow
                    key={`ai-chat-${event.id}`}
                    id={`notifications-ai-chat-${event.id}`}
                    source="AI Chat"
                    label={event.label}
                    hint={event.hint}
                    sound={rule.sound}
                    notify={rule.notify}
                    busy={busy}
                    onSound={(sound) => setAiChatRule(event.id, { sound })}
                    onNotify={(notify) => {
                      setAiChatRule(event.id, { notify });
                      ensureNotifyPermission(notify);
                    }}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
});

function AlertRow({
  id,
  source,
  label,
  hint,
  sound,
  notify,
  busy,
  onSound,
  onNotify,
}: {
  id: string;
  source: string;
  label: string;
  hint: string;
  sound: AgentSoundId;
  notify: boolean;
  busy: boolean;
  onSound: (sound: AgentSoundId) => void;
  onNotify: (notify: boolean) => void;
}) {
  const changed = useChangedClass(id);
  return (
    <tr id={id} className={cn("border-b border-zinc-800/80", changed)} title={hint}>
      <td id={`${id}-source`} className="px-2 py-1.5 align-middle text-xs text-zinc-400">
        {source}
      </td>
      <td id={`${id}-event`} className="px-2 py-1.5 align-middle">
        <div id={`${id}-title`} className="flex min-w-0 items-baseline gap-2">
          <span id={`${id}-label`} className="shrink-0 text-sm text-zinc-100">
            {label}
          </span>
          <span id={`${id}-hint`} className="truncate text-xs text-zinc-500">
            {hint}
          </span>
        </div>
      </td>
      <td id={`${id}-sound-cell`} className="px-2 py-1.5 align-middle">
        <label id={`${id}-sound-label`} htmlFor={`${id}-sound`} className="sr-only">
          {label} sound
        </label>
        <select
          id={`${id}-sound`}
          aria-label={`${source} ${label} sound`}
          value={sound}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            if (!isAgentSound(next)) return;
            onSound(next);
          }}
          className={selectClass}
        >
          {AGENT_SOUNDS.map((option) => (
            <option id={`${id}-sound-${option.id}`} key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </td>
      <td id={`${id}-preview-cell`} className="px-2 py-1.5 align-middle">
        <Button
          id={`${id}-play`}
          size="xs"
          variant="ghost"
          type="button"
          disabled={busy || sound === "none"}
          title={sound === "none" ? "Pick a sound to preview" : `Play ${sound}`}
          aria-label={`Play ${source} ${label} sound`}
          onClick={() => playAgentSound(sound)}
          className="size-7 px-0"
        >
          <Volume2 id={`${id}-play-icon`} size={14} />
        </Button>
      </td>
      <td id={`${id}-notify-cell`} className="px-2 py-1.5 align-middle">
        <label id={`${id}-notify-label`} htmlFor={`${id}-notify`} title="Show a Windows notification" className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
          <input
            id={`${id}-notify`}
            type="checkbox"
            checked={notify}
            disabled={busy}
            onChange={(event) => onNotify(event.target.checked)}
            className="size-3.5 accent-sky-500"
          />
          Notify
        </label>
      </td>
    </tr>
  );
}
