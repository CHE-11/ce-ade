import { scaledPx, subscribeZoom } from "./zoom";

export const CHAT_METRICS_KEY = "ce-ade.chat-metrics";

export const DEFAULT_CHAT_TEXT_SIZE = 13;
export const MIN_CHAT_TEXT_SIZE = 11;
export const MAX_CHAT_TEXT_SIZE = 20;

/** Line height as a percent of the font size. 160 matches the chat's previous relaxed spacing. */
export const DEFAULT_CHAT_LINE_HEIGHT = 160;
export const MIN_CHAT_LINE_HEIGHT = 120;
export const MAX_CHAT_LINE_HEIGHT = 200;
export const CHAT_LINE_HEIGHT_STEP = 10;

export const DEFAULT_CHAT_MESSAGE_GAP = 12;
export const MIN_CHAT_MESSAGE_GAP = 4;
export const MAX_CHAT_MESSAGE_GAP = 32;

/** Width of the conversation column, in pixels. 768 matches the previous max-w-3xl column. */
export const DEFAULT_CHAT_WIDTH = 768;
export const MIN_CHAT_WIDTH = 480;
export const MAX_CHAT_WIDTH = 1200;
export const CHAT_WIDTH_STEP = 8;

export type ChatMetrics = {
  textSize: number;
  lineHeight: number;
  messageGap: number;
  width: number;
};

export const DEFAULT_CHAT_METRICS: ChatMetrics = {
  textSize: DEFAULT_CHAT_TEXT_SIZE,
  lineHeight: DEFAULT_CHAT_LINE_HEIGHT,
  messageGap: DEFAULT_CHAT_MESSAGE_GAP,
  width: DEFAULT_CHAT_WIDTH,
};

let applied: ChatMetrics = { ...DEFAULT_CHAT_METRICS };

function paintChatMetrics(metrics: ChatMetrics, zoom?: number) {
  const root = document.documentElement;
  root.style.setProperty("--chat-text-size", scaledPx(metrics.textSize, zoom));
  // Line height is a ratio of the font size, so zooming the font scales the gap with it.
  root.style.setProperty("--chat-line-height", String(metrics.lineHeight / 100));
  root.style.setProperty("--chat-message-gap", scaledPx(metrics.messageGap, zoom));
  root.style.setProperty("--chat-width", scaledPx(metrics.width, zoom));
}

function clampMetric(value: unknown, min: number, max: number, fallback: number, step = 1) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  const rounded = step > 1 ? Math.round(number / step) * step : Math.round(number);
  return Math.min(max, Math.max(min, rounded));
}

export function chatMetricsFrom(input: Partial<ChatMetrics> | null | undefined): ChatMetrics {
  return {
    textSize: clampMetric(input?.textSize, MIN_CHAT_TEXT_SIZE, MAX_CHAT_TEXT_SIZE, DEFAULT_CHAT_TEXT_SIZE),
    lineHeight: clampMetric(input?.lineHeight, MIN_CHAT_LINE_HEIGHT, MAX_CHAT_LINE_HEIGHT, DEFAULT_CHAT_LINE_HEIGHT, CHAT_LINE_HEIGHT_STEP),
    messageGap: clampMetric(input?.messageGap, MIN_CHAT_MESSAGE_GAP, MAX_CHAT_MESSAGE_GAP, DEFAULT_CHAT_MESSAGE_GAP),
    width: clampMetric(input?.width, MIN_CHAT_WIDTH, MAX_CHAT_WIDTH, DEFAULT_CHAT_WIDTH, CHAT_WIDTH_STEP),
  };
}

export function readChatMetrics(): ChatMetrics {
  try {
    const raw = localStorage.getItem(CHAT_METRICS_KEY);
    if (!raw) {
      return { ...DEFAULT_CHAT_METRICS };
    }
    return chatMetricsFrom(JSON.parse(raw) as Partial<ChatMetrics>);
  } catch {
    return { ...DEFAULT_CHAT_METRICS };
  }
}

export function applyChatMetrics(metrics: Partial<ChatMetrics> | null | undefined) {
  const next = chatMetricsFrom(metrics);
  applied = next;
  paintChatMetrics(next);
  return next;
}

applied = readChatMetrics();
paintChatMetrics(applied);
subscribeZoom((zoom) => paintChatMetrics(applied, zoom));

export function publishChatMetrics(metrics: Partial<ChatMetrics> | null | undefined) {
  const next = applyChatMetrics(metrics);
  try {
    localStorage.setItem(CHAT_METRICS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  return next;
}

export function chatMetricsFromSettings(settings: {
  chatTextSize?: number;
  chatLineHeight?: number;
  chatMessageGap?: number;
  chatWidth?: number;
} | null | undefined): ChatMetrics {
  return chatMetricsFrom({
    textSize: settings?.chatTextSize,
    lineHeight: settings?.chatLineHeight,
    messageGap: settings?.chatMessageGap,
    width: settings?.chatWidth,
  });
}

export function sameChatMetrics(left: ChatMetrics, right: ChatMetrics) {
  return left.textSize === right.textSize && left.lineHeight === right.lineHeight && left.messageGap === right.messageGap && left.width === right.width;
}
