export type Access = { create: boolean; send: boolean; decide: boolean; stop?: boolean; archive?: boolean };
// Desktop-only allowlist. Never include local project IDs in a published catalog.
export type SharingScope = { projects: "all" | string[] };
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
  /** The answers this device may give. Missing when it may give any. */
  choices?: ("once" | "deny" | "never" | "alwaysAny" | "alwaysProject" | "allowTurn" | "allowChat")[];
  /** Why the desktop asked, such as Always Ask, Custom Rule, or Custom Policy. */
  reason?: string;
};
export type ApprovalAsk = {
  model: string;
  thinking: string;
  models: { id: string; label: string }[];
  ready: boolean;
  error?: string;
};
export type Message = { role: string; text: string };
// Missing on older desktops. Null follows the previous queued provider.
export type QueuedMessage = { id: string; text: string; provider?: string | null };
export type QueueAction = { action: "send" | "cancel" } | { action: "provider"; provider: string | null };
export type Inference = { model: string; thinking: string | null; mode?: string };
export type Provider = {
  id: string;
  label: string;
  models: { id: string; label: string; defaultThinking?: string | null }[];
  defaultModel: string;
  defaultThinking: string | null;
  loading?: boolean;
  modelError?: string;
};
export type Chat = {
  /** Opaque provider session behind this stable conversation ID. */
  segment?: string;
  inference?: Inference;
  id: string;
  project: string;
  worktree?: string;
  agent: string;
  title: string;
  updated: number;
  status: string;
  stopTurn?: string;
  actions: Action[];
  messages?: Message[];
  queue?: QueuedMessage[];
  /** Unsent desktop composer text. Absent until the open chat has synced, empty when there is none. */
  draft?: string;
  /** Desktop attachments that go with the draft but are not mentioned in its text. */
  draftAttachments?: number;
  more?: boolean;
  error?: string;
};
export type LocationOption = { id: string; name: string };
export type WorktreeChoice = { id: string } | { repo: string; branch: string };
export type Project = {
  id: string; name: string; agents: string[];
  repos?: LocationOption[];
  worktrees?: LocationOption[];
};
export type Catalog = {
  version: 2;
  daemonVersion?: string;
  providers?: Provider[];
  thinkingLevels?: { id: string; label: string }[];
  /** How the agent works on a message. The first one is the default. */
  modes?: { id: string; label: string }[];
  canCreateProject?: boolean;
  canQueue?: boolean;
  access: Access;
  projects: Project[];
  chats: Chat[];
  seen: number;
  results: Record<string, string>;
  approvalAsk?: ApprovalAsk;
  /** Ask AI reviews keyed by the companion receipt. */
  reviews?: Record<string, string>;
};
export type Request =
  | { kind: "createProject"; name: string }
  | { kind: "worktree"; id: string; segment?: string; project: string; worktree: WorktreeChoice | null }
  | { kind: "stop"; id: string; turn: string }
  | ({ kind: "queue"; id: string; segment?: string; item: string } & QueueAction)
  | { kind: "archive"; id: string; segment: string }
  | { kind: "read"; id: string; limit: number }
  // `draft` is the desktop draft the text came from. The desktop clears it only if it is unchanged.
  | { kind: "send"; id: string; text: string; queue?: boolean; inference?: Inference; segment?: string; draft?: string }
  | { kind: "switchProvider"; id: string; segment: string; agent: string; text: string; inference?: Inference; draft?: string }
  | { kind: "create"; project: string; agent: string; text: string; worktree?: WorktreeChoice; inference?: Inference }
  | {
      kind: "decide";
      id: string;
      action: string;
      choice: "answer" | "once" | "deny" | "never" | "alwaysAny" | "alwaysProject" | "allowTurn" | "allowChat" | "build" | "revise";
      text?: string;
      answers?: { id: string; selected: string[]; other?: string }[];
    }
  | { kind: "askApproval"; id: string; action: string; model?: string; thinking?: string };
export type Bridge = (
  access: Access,
  active: () => boolean,
  command?: Request,
  receipt?: string,
  scope?: SharingScope,
) => Promise<Catalog | boolean>;
/** Desktop Projects also uses this to keep running chats out of its finished group. */
export function attentionStatus(kind?: string) {
  return !!kind && !["done", "cancelled", "idle"].includes(kind);
}
export const failed = (chat: Chat) => chat.status === "failure" || !!chat.error;
export const unreadCompletion = (chat: Chat) => chat.status === "attention" && !chat.actions.length;
export function needsAttention(chat: Chat) {
  return chat.actions.length > 0 || unreadCompletion(chat) || failed(chat);
}
export function permitted(access: Access, command: Request) {
  if (command.kind === "worktree" || command.kind === "switchProvider" || command.kind === "createProject")
    return access.create === true && access.send === true;
  if (command.kind === "queue") return access.send === true &&
    (command.action === "cancel" || command.action === "send" || (command.action === "provider" && access.create === true));
  if (command.kind === "askApproval") return access.decide === true;
  return (
    command.kind === "read" ||
    ((["create", "send", "decide", "stop", "archive"] as string[]).includes(command.kind) && access[command.kind] === true)
  );
}
