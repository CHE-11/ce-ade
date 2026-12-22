export type Access = { create: boolean; send: boolean; decide: boolean; stop?: boolean };
// Desktop-only allowlist. Never include local project IDs in a published catalog.
export type SharingScope = { projects: "all" | string[]; ai: boolean };
export type Question = {
  id: string;
  question: string;
  multiSelect: boolean;
  options: { label: string; description?: string; recommended: boolean }[];
};
export type Action = {
  id: string;
  kind: "question" | "approval" | "plan";
  title: string;
  body: string;
  questions?: Question[];
  build?: boolean;
};
export type Message = { role: string; text: string };
export type Chat = {
  id: string;
  project: string;
  agent: string;
  title: string;
  updated: number;
  status: string;
  stopTurn?: string;
  actions: Action[];
  messages?: Message[];
  more?: boolean;
  error?: string;
};
export type Project = { id: string; name: string; agents: string[] };
export type Catalog = {
  version: 2;
  access: Access;
  projects: Project[];
  chats: Chat[];
  ai: boolean;
  seen: number;
  results: Record<string, string>;
};
export type Request =
  | { kind: "stop"; id: string; turn: string }
  | { kind: "read"; id: string; limit: number }
  | { kind: "send"; id: string; text: string }
  | { kind: "create"; project: string; agent: string; text: string }
  | {
      kind: "decide";
      id: string;
      action: string;
      choice: "answer" | "once" | "deny" | "never" | "alwaysAny" | "alwaysProject" | "build" | "revise";
      text?: string;
      answers?: { id: string; selected: string[]; other?: string }[];
    };
export type Bridge = (
  access: Access,
  active: () => boolean,
  command?: Request,
  receipt?: string,
  scope?: SharingScope,
) => Promise<Catalog | boolean>;
export function attentionStatus(kind?: string) {
  return !!kind && !["done", "cancelled", "idle"].includes(kind);
}
export function needsAttention(chat: Chat) {
  return chat.actions.length > 0 || attentionStatus(chat.status);
}
export function permitted(access: Access, command: Request) {
  return (
    command.kind === "read" ||
    ((["create", "send", "decide", "stop"] as string[]).includes(command.kind) && access[command.kind] === true)
  );
}
