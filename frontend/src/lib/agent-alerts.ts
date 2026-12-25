import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import type { TurnStatus } from "../../../types/agents";
import type { AgentAlertRule, AgentAlerts, AgentSettings, AgentSoundId } from "../../../types/git";
import { builtinAgentLabel } from "./agent-models";

export const AGENT_SOUNDS: { id: AgentSoundId; label: string }[] = [
  { id: "none", label: "None" },
  { id: "chime", label: "Chime" },
  { id: "bell", label: "Bell" },
  { id: "pop", label: "Pop" },
  { id: "ding", label: "Ding" },
  { id: "soft", label: "Soft" },
  { id: "knock", label: "Knock" },
  { id: "alert", label: "Alert" },
];

export const AGENT_ALERT_EVENTS: { id: keyof Omit<AgentAlerts, "whenBackground">; label: string; hint: string }[] = [
  { id: "done", label: "Done", hint: "The agent finished the turn." },
  { id: "approval", label: "Approval needed", hint: "A tool is waiting for your approval during a turn." },
  { id: "attention", label: "Needs attention", hint: "The turn ended because permission was denied." },
  { id: "failure", label: "Failed", hint: "The turn stopped with an error or a timeout." },
  { id: "cancelled", label: "Cancelled", hint: "The turn was cancelled." },
];

export const DEFAULT_AGENT_ALERTS: AgentAlerts = {
  whenBackground: true,
  done: { sound: "chime", notify: true },
  approval: { sound: "bell", notify: true },
  attention: { sound: "bell", notify: true },
  failure: { sound: "alert", notify: true },
  cancelled: { sound: "none", notify: false },
};

const SOUND_IDS = new Set<string>(AGENT_SOUNDS.map((sound) => sound.id));

export function isAgentSound(value: string | null | undefined): value is AgentSoundId {
  return typeof value === "string" && SOUND_IDS.has(value);
}

function normalizeRule(value: Partial<AgentAlertRule> | null | undefined, fallback: AgentAlertRule): AgentAlertRule {
  return {
    sound: isAgentSound(value?.sound) ? value.sound : fallback.sound,
    notify: typeof value?.notify === "boolean" ? value.notify : fallback.notify,
  };
}

/** Fills anything an older settings file left out, and drops a sound name this build does not know. */
export function normalizeAgentAlerts(value: Partial<AgentAlerts> | null | undefined): AgentAlerts {
  return {
    whenBackground: typeof value?.whenBackground === "boolean" ? value.whenBackground : DEFAULT_AGENT_ALERTS.whenBackground,
    done: normalizeRule(value?.done, DEFAULT_AGENT_ALERTS.done),
    approval: normalizeRule(value?.approval, DEFAULT_AGENT_ALERTS.approval),
    attention: normalizeRule(value?.attention, DEFAULT_AGENT_ALERTS.attention),
    failure: normalizeRule(value?.failure, DEFAULT_AGENT_ALERTS.failure),
    cancelled: normalizeRule(value?.cancelled, DEFAULT_AGENT_ALERTS.cancelled),
  };
}

type Tone = {
  frequency: number;
  delay: number;
  duration: number;
  type: OscillatorType;
  gain: number;
  endFrequency?: number;
};

const PRESETS: Record<Exclude<AgentSoundId, "none">, Tone[]> = {
  chime: [
    { frequency: 523.25, delay: 0, duration: 0.18, type: "sine", gain: 0.16 },
    { frequency: 659.25, delay: 0.11, duration: 0.22, type: "sine", gain: 0.16 },
    { frequency: 783.99, delay: 0.22, duration: 0.34, type: "sine", gain: 0.14 },
  ],
  bell: [
    { frequency: 880, delay: 0, duration: 0.55, type: "sine", gain: 0.18 },
    { frequency: 1760, delay: 0, duration: 0.28, type: "sine", gain: 0.04 },
  ],
  pop: [{ frequency: 620, delay: 0, duration: 0.09, type: "sine", gain: 0.2, endFrequency: 220 }],
  ding: [{ frequency: 1046.5, delay: 0, duration: 0.32, type: "triangle", gain: 0.14 }],
  soft: [
    { frequency: 392, delay: 0, duration: 0.36, type: "sine", gain: 0.1 },
    { frequency: 493.88, delay: 0.16, duration: 0.42, type: "sine", gain: 0.08 },
  ],
  knock: [
    { frequency: 196, delay: 0, duration: 0.07, type: "sine", gain: 0.22 },
    { frequency: 146, delay: 0.12, duration: 0.09, type: "sine", gain: 0.18 },
  ],
  alert: [
    { frequency: 740, delay: 0, duration: 0.12, type: "triangle", gain: 0.14 },
    { frequency: 587.33, delay: 0.14, duration: 0.18, type: "triangle", gain: 0.14 },
  ],
};

let context: AudioContext | null = null;

function audioContext() {
  if (!context) context = new AudioContext();
  if (context.state === "suspended") void context.resume();
  return context;
}

/** WebView audio stays suspended until the first click or keypress. */
export function installAgentAlertAudio() {
  const unlock = () => {
    const ctx = audioContext();
    void ctx.resume().then(() => {
      if (ctx.state === "running") {
        window.removeEventListener("pointerdown", unlock);
        window.removeEventListener("keydown", unlock);
      }
    });
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
}

function playTone(ctx: AudioContext, tone: Tone) {
  const start = ctx.currentTime + tone.delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = tone.type;
  osc.frequency.setValueAtTime(tone.frequency, start);
  if (tone.endFrequency && tone.endFrequency !== tone.frequency) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, tone.endFrequency), start + tone.duration);
  }
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, tone.gain), start + Math.min(0.02, tone.duration * 0.35));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + tone.duration + 0.02);
}

export function playAgentSound(sound: AgentSoundId) {
  if (sound === "none") return;
  const tones = PRESETS[sound];
  if (!tones) return;
  const ctx = audioContext();
  const start = () => {
    for (const tone of tones) playTone(ctx, tone);
  };
  if (ctx.state === "suspended") {
    void ctx.resume().then(start).catch(() => undefined);
    return;
  }
  start();
}

export type NotificationPermission = "granted" | "denied" | "prompt";

export async function notificationPermission(): Promise<NotificationPermission> {
  try {
    if (await isPermissionGranted()) return "granted";
    return "prompt";
  } catch {
    return "prompt";
  }
}

export async function allowNotifications(): Promise<NotificationPermission> {
  try {
    if (await isPermissionGranted()) return "granted";
    const next = await requestPermission();
    if (next === "granted") return "granted";
    if (next === "denied") return "denied";
    return "prompt";
  } catch {
    return "denied";
  }
}

export async function sendAgentNotification(title: string, body: string) {
  const permission = await allowNotifications();
  if (permission !== "granted") return permission;
  await sendNotification({ title, body });
  return "granted" as const;
}

type AgentTurnAlertKind = Exclude<keyof Omit<AgentAlerts, "whenBackground">, "approval">;

export function alertKindFor(status: TurnStatus): AgentTurnAlertKind {
  switch (status) {
    case "done":
      return "done";
    case "permissionDenied":
      return "attention";
    case "cancelled":
      return "cancelled";
    default:
      return "failure";
  }
}

/** Quiet while the user is looking at the chat that just finished, when that option is on. */
export function alertSuppressed(whenBackground: boolean, watching: boolean) {
  if (!whenBackground) return false;
  const visible = document.visibilityState === "visible" && document.hasFocus();
  return visible && watching;
}

function clip(text: string, max: number) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

function agentLabel(settings: AgentSettings, agent: string) {
  const custom = settings.customAgents.find((item) => item.name.toLowerCase() === agent.toLowerCase());
  return custom?.label.trim() || builtinAgentLabel(agent);
}

const VERBS: Record<AgentTurnAlertKind, string> = {
  done: "finished",
  attention: "needs attention",
  failure: "failed",
  cancelled: "was cancelled",
};

export async function alertAgentApproval(
  settings: AgentSettings,
  input: { agent: string; session: string; tool: string; watching: boolean },
) {
  const alerts = normalizeAgentAlerts(settings.alerts);
  const rule = alerts.approval;
  if (rule.sound === "none" && !rule.notify) return;
  if (alertSuppressed(alerts.whenBackground, input.watching)) return;
  const title = clip(`${agentLabel(settings, input.agent)} needs approval`, 100);
  const body = clip(`${input.session} — ${input.tool || "A tool"} is waiting for approval. Open the chat to review.`, 180);
  if (rule.sound !== "none") {
    try {
      playAgentSound(rule.sound);
    } catch {}
  }
  if (rule.notify) await sendAgentNotification(title, body);
}

export async function alertAgentQuestion(
  settings: AgentSettings,
  input: { agent: string; session: string; title?: string | null; question: string; watching: boolean },
) {
  const alerts = normalizeAgentAlerts(settings.alerts);
  const rule = alerts.approval;
  if (rule.sound === "none" && !rule.notify) return;
  if (alertSuppressed(alerts.whenBackground, input.watching)) return;
  const name = agentLabel(settings, input.agent);
  const title = clip(`${name} has a question`, 100);
  const detail = input.title?.trim() || input.question.trim() || "Waiting for your answer";
  const body = clip(`${input.session} — ${detail}`, 180);
  if (rule.sound !== "none") {
    try {
      playAgentSound(rule.sound);
    } catch {}
  }
  if (rule.notify) await sendAgentNotification(title, body);
}

export async function alertAgentTurn(
  settings: AgentSettings,
  input: { agent: string; session: string; status: TurnStatus; message: string | null; prompt: string; watching: boolean },
) {
  const alerts = normalizeAgentAlerts(settings.alerts);
  const kind = alertKindFor(input.status);
  const rule = alerts[kind];
  if (rule.sound === "none" && !rule.notify) return;
  if (alertSuppressed(alerts.whenBackground, input.watching)) return;
  const name = agentLabel(settings, input.agent);
  const title = clip(`${name} ${VERBS[kind]}`, 100);
  const detail = input.message?.trim() || (kind === "done" || kind === "cancelled" ? input.prompt : "");
  const body = clip(detail ? `${input.session} — ${detail}` : input.session, 180);
  if (rule.sound !== "none") {
    try {
      playAgentSound(rule.sound);
    } catch {
      // The turn still finishes when audio is unavailable.
    }
  }
  if (rule.notify) await sendAgentNotification(title, body);
}
