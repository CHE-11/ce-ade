import { chatLabel } from "./agent-summary";
import { explorerSearchScore } from "./explorer-view";

const NAMES_KEY = "ce-ade.agent-history-search-names";
const OLDEST_KEY = "ce-ade.agent-history-search-oldest";

export type HistorySearchChat = {
  title?: string | null;
  requestSummary?: string | null;
  name?: string | null;
  transcript?: { sourceDevice?: string | null } | null;
};

function readFlag(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function storeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // Ignore quota and private-mode failures; the toggle still applies for this session.
  }
}

export function readHistoryNamesOnly() {
  return readFlag(NAMES_KEY);
}

export function storeHistoryNamesOnly(namesOnly: boolean) {
  storeFlag(NAMES_KEY, namesOnly);
}

export function readHistoryOldestFirst() {
  return readFlag(OLDEST_KEY);
}

export function storeHistoryOldestFirst(oldest: boolean) {
  storeFlag(OLDEST_KEY, oldest);
}

/** Loose chat-name match: substrings, compact names, subsequences, and one-character typos. */
export function historyChatScore(session: HistorySearchChat, provider: string, query: string) {
  const label = chatLabel(session);
  const haystack = [provider, label, session.name, session.requestSummary, session.transcript?.sourceDevice]
    .filter(Boolean)
    .join(" ");
  return explorerSearchScore(haystack, label, query);
}

export function compareHistoryStamp(left: string | null | undefined, right: string | null | undefined, oldest: boolean) {
  const leftStamp = left?.trim() ?? "";
  const rightStamp = right?.trim() ?? "";
  if (!leftStamp && !rightStamp) return 0;
  if (!leftStamp) return 1;
  if (!rightStamp) return -1;
  return oldest ? leftStamp.localeCompare(rightStamp) : rightStamp.localeCompare(leftStamp);
}
