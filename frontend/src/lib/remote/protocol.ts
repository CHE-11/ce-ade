import type { ExchangeFile } from "../../../../types/git";

export const chunkBytes = 192 * 1024;
export const maxFiles = 2000;
export const maxMiB = 512;
export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type Rule = "deny" | "ask" | "allow";
export const actions = ["sendPrompt", "receivePrompt", "sendResponse", "receiveResponse", "sendFiles", "receiveFiles"] as const;
export type Action = typeof actions[number];
export type Rules = Record<Action, Rule>;
export const denied: Rules = {
  sendPrompt: "deny", receivePrompt: "deny", sendResponse: "deny",
  receiveResponse: "deny", sendFiles: "deny", receiveFiles: "deny",
};
// Only the computer that entered the code stores the remote relay owner for reconnects.
export function localRole(pairing: { owner: string }) {
  return pairing.owner ? "Controller" : "Agent";
}
export const roleActions: Record<ReturnType<typeof localRole>, readonly Action[]> = {
  Controller: ["sendPrompt", "receiveResponse", "sendFiles", "receiveFiles"],
  Agent: ["receivePrompt", "sendResponse", "sendFiles", "receiveFiles"],
};

export type Offer = {
  kind: "offer"; id: string; files: ExchangeFile[]; prompt: string; responses: boolean;
};
type Control = "finish" | "cancel" | "denied" | "resume" | "missing";
// Only the effective capabilities cross the link. No paths, keys or project names.
export type AgentReadiness = {
  kind: "readiness"; chats: Rule | "inbox" | "provider"; replies: Rule; files: Rule;
};
export function chatBlock(status?: AgentReadiness) {
  switch (status?.chats) {
    case "deny": return "Incoming chats are off on the Agent";
    case "inbox": return "The Agent needs an inbox";
    case "provider": return "The Agent needs a provider";
    default: return "";
  }
}
export function directText(rules: Rules, status: AgentReadiness | undefined, hasFiles: boolean) {
  return !hasFiles && rules.sendPrompt === "allow" && status?.chats === "allow" &&
    rules.receiveResponse !== "ask" && (rules.receiveResponse === "deny" || status.replies !== "ask");
}
export type Packet = Offer | AgentReadiness
  | { kind: "chunk"; id: string; index: number; offset: number; data: string }
  | { kind: "ready"; id: string; step: number }
  | { [K in Control]: { kind: K; id: string } }[Control]
  | { kind: "receipt"; id: string; responses: boolean }
  | { kind: "response"; id: string; seq: number; status: "running" | "done" | "failed"; text: string };

export function sizeOf(files: ExchangeFile[]) {
  return files.reduce((n, f) => n + f.size, 0);
}
const integer = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
function validFile(f: ExchangeFile) {
  return !!f && typeof f.path === "string" && f.path.length > 0 && f.path.length <= 480 &&
    typeof f.hash === "string" && /^[0-9a-f]{64}$/.test(f.hash) && integer(f.size) &&
    Object.keys(f).length === 3;
}
export function packet(value: unknown): value is Packet {
  if (!value || typeof value !== "object") return false;
  const p = value as Packet;
  if (p.kind === "readiness") {
    const rule = (v: unknown) => v === "allow" || v === "ask" || v === "deny";
    return Object.keys(p).length === 4 && rule(p.replies) && rule(p.files) &&
      (rule(p.chats) || p.chats === "inbox" || p.chats === "provider");
  }
  if (typeof p.id !== "string" || !uuid.test(p.id)) return false;
  const keys = Object.keys(p).length;
  switch (p.kind) {
    case "offer":
      return keys === 5 && Array.isArray(p.files) && p.files.length <= maxFiles && p.files.every(validFile) &&
        sizeOf(p.files) <= maxMiB * 1048576 && typeof p.prompt === "string" && p.prompt.length <= 30000 &&
        (p.prompt ? !!p.prompt.trim() : p.files.length > 0) && typeof p.responses === "boolean";
    case "chunk": return keys === 5 && integer(p.index) && integer(p.offset) &&
      typeof p.data === "string" && p.data.length <= chunkBytes * 4 / 3;
    case "ready": return keys === 3 && integer(p.step);
    case "receipt": return keys === 3 && typeof p.responses === "boolean";
    case "response": return keys === 5 && integer(p.seq) && typeof p.text === "string" &&
      p.text.length <= 262144 && ["running", "done", "failed"].includes(p.status);
    case "denied": case "finish": case "cancel": case "resume": case "missing": return keys === 2;
    default: return false;
  }
}

export function required(prompt: string, files: number, incoming: boolean): Action[] {
  const result: Action[] = [];
  if (prompt.trim()) result.push(incoming ? "receivePrompt" : "sendPrompt");
  if (files) result.push(incoming ? "receiveFiles" : "sendFiles");
  return result;
}
export function permits(device: { owner: string; rules: Rules }, action: Action) {
  return roleActions[localRole(device)].includes(action) &&
    (device.rules[action] === "allow" || device.rules[action] === "ask");
}
export function ownerKey(project: string, agent: string, session: string, recordId?: string | null) {
  return JSON.stringify([project, agent, session, recordId ?? null]);
}
