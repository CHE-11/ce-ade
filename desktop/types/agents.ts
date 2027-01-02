/** A turn in ce-ade's agent service that this window can show again. */
export interface RunningAgentTurn {
  coordinated?: boolean;
  turnId: string;
  project: string;
  agent: string;
  session: string;
  recordId: string;
  prompt: string;
  workMode: string | null;
  startedAt: number;
}

/** ce-ade's own agent process. It keeps turns running while the window is closed. */
export interface AgentServiceStatus {
  running: boolean;
  /** From another build of ce-ade. */
  outdated: boolean;
  epoch: string | null;
  version: string | null;
  pid: number | null;
  turns: number;
  keepAwake?: "idle" | "active" | "delay" | "unavailable" | null;
  error: string | null;
  log: string;
  agents: string[];
}

export interface DaemonHello {
  protocol: number;
  connectProtocol: number;
  build: string;
  pid: number;
  epoch: string;
}

export interface DaemonDriverCheck {
  provider: string;
  enabled: boolean;
  cliPath: string | null;
  cliFound: boolean;
  note: string;
}

export interface DaemonActiveTurn {
  chat: string;
  turn: string;
  provider: string;
  cwd: string;
}

export interface AgentServiceDiagnostics {
  status: AgentServiceStatus;
  home: string;
  chatsDir: string;
  currentExe: string | null;
  currentBuild: string | null;
  installedExe: string | null;
  installedExeExists: boolean;
  controlAddress: string;
  toolsAddress: string;
  stateFile: string;
  stateJson: unknown;
  errorFile: string;
  errorText: string | null;
  hello: DaemonHello | null;
  activeTurns: DaemonActiveTurn[];
  openChats: string[];
  closing: boolean;
  connectError: string | null;
  pingMs: number | null;
  drivers: DaemonDriverCheck[];
}

export interface DaemonTestEvent {
  elapsedMs: number;
  seq: number | null;
  kind: string;
  data: unknown;
}

export interface DaemonTestResult {
  ok: boolean;
  action: "start" | "ping" | "restart" | "models" | "prompt" | string;
  provider: string | null;
  durationMs: number;
  connectMs: number | null;
  firstEventMs: number | null;
  status: string | null;
  stopReason: string | null;
  reply: string | null;
  thought: string | null;
  usage: unknown;
  summary: string;
  error: string | null;
  data: unknown;
  events: DaemonTestEvent[];
}

export interface DaemonTestPromptInput {
  provider: string;
  cwd?: string | null;
  prompt: string;
  model?: string | null;
  effort?: string | null;
  access?: "none" | "read";
  timeoutSecs?: number;
  includeMcp?: boolean;
}

/** One provider × work mode × security level in the Logs compatibility matrix. */
export interface CompatMatrixCase {
  provider: string;
  workMode: string;
  permissionMode: string;
  prompt: string;
}

export interface CompatMatrixInput {
  cwd?: string | null;
  timeoutSecs?: number;
  cases: CompatMatrixCase[];
}

export interface CompatMatrixCaseResult {
  ok: boolean;
  skipped: boolean;
  provider: string;
  workMode: string;
  permissionMode: string;
  effectivePermission: string;
  durationMs: number;
  status: string | null;
  reply: string | null;
  summary: string;
  error: string | null;
}

export interface CompatMatrixProgress {
  running: boolean;
  cancelled: boolean;
  done: number;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  current: Pick<CompatMatrixCase, "provider" | "workMode" | "permissionMode"> | null;
  latest: CompatMatrixCaseResult | null;
}

export interface CompatMatrixResult {
  ok: boolean;
  cancelled: boolean;
  durationMs: number;
  passed: number;
  failed: number;
  skipped: number;
  summary: string;
  cases: CompatMatrixCaseResult[];
}

export interface AgentRuntimeStatus {
  ready: boolean;
  nodePath: string | null;
  nodeVersion: string | null;
  builtinAgents: string[];
  orchestratorHarnesses?: string[];
  message: string | null;
}

export interface AgentSession {
  /** Parent record ID. Equal to recordId on the Orchestrator itself. */
  orchestratorId?: string;
  orchestration?: { phase: string; reviewed: number; total: number };
  recordId: string;
  name: string;
  cwd: string;
  closed: boolean;
  lastUsedAt: string | null;
  createdAt?: string | null;
  title: string | null;
  /** Short line for the latest request. Updated on every send. */
  requestSummary: string | null;
  /** Nothing was ever sent. Opening a chat tab already saves a record. */
  empty?: boolean;
}

/** Agent process health for a chat. */
export type AgentProcessState = "running" | "idle" | "dead" | "no-session";

export interface AgentProcessStatus {
  state: AgentProcessState;
  summary: string | null;
  exitCode: number | null;
  signal: string | null;
  uptime: string | null;
}

/** An image or video sent with one agent prompt. */
export interface AgentAttachment {
  name: string;
  mime: string;
  kind: "image" | "video";
  /** Absolute path. Images are read and embedded. Videos are linked. */
  path: string;
}

/** How the user answered an agent permission request. */
export type AgentPermissionDecision = "once" | "deny" | "alwaysProject" | "alwaysAny" | "never" | "allowTurn" | "allowChat";

export interface ChatProject {
  id: string;
  path: string;
  access: "read" | "edit";
}

export interface PromptRequest {
  expectedWorktree?: string;
  /** Edits beside other chats in the same checkout. Off waits for them. */
  shareCheckout?: boolean;
  additionalProjects?: ChatProject[];
  turnId: string;
  project: string;
  agent: string;
  session: string;
  recordId: string | null;
  prompt: string;
  /** File references from this message, before adding generated instructions. */
  rulePaths?: string[];
  permissionMode: string;
  policyJson: string;
  /** Tool names and command heads that require approval even when the mode would allow them. Ignored when `policyOverride` is set. */
  alwaysAsk: string[];
  /** One-turn policy JSON for "Allow and retry". */
  policyOverride: string | null;
  model: string | null;
  /** Reasoning effort. Empty uses the agent's own default. */
  thinking: string | null;
  fast?: boolean;
  timeoutSecs: number;
  attachments: AgentAttachment[];
  workMode?: string | null;
  /** Resolved work-mode policy. Missing keeps the built-in id checks. */
  modeSpec?: import("./git").ModeSpec;
  /** Computer use for this chat. Applies on the next turn. */
  computerUse?: boolean;
  /** Skip later approval asks for this chat. Hard denials still apply. */
  allowAll?: boolean;
}

export type TurnStatus = "done" | "error" | "usage" | "timeout" | "noSession" | "permissionDenied" | "cancelled";

export interface TurnResult {
  turnId: string;
  status: TurnStatus;
  code: number | null;
  stopReason: string | null;
  recordId: string | null;
  message: string | null;
  stderr: string;
  argv: string[];
}

/** One streamed agent event for a turn. */
export interface AgentEvent {
  turnId: string;
  /** ce-ade's own chat ID. It stays the same when the provider session changes. */
  chatId?: string;
  agent?: string;
  message: AcpMessage;
}

/** What runs a chat. `daemon` is ce-ade's own agent service. */
export type ChatRuntime = "daemon";

/** One agent-log line. `sent` is what ce-ade gave the runtime: a command line or a stdin body. */
export interface AgentLog {
  turnId: string;
  runtime: ChatRuntime;
  stream: "stderr" | "stdout" | "ce-ade" | "sent";
  line: string;
}

export interface AcpMessage {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: {
    sessionId?: string;
    update?: AcpUpdate;
    [key: string]: unknown;
  };
  result?: { stopReason?: string; [key: string]: unknown };
  error?: { code?: number; message?: string; data?: unknown };
  _meta?: Record<string, unknown>;
}

export interface AcpContent {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface AcpToolLocation {
  path: string;
  line?: number;
}

export interface AcpToolContent {
  type: string;
  content?: AcpContent;
  path?: string;
  oldText?: string | null;
  newText?: string;
  terminalId?: string;
}

export interface AcpPlanEntry {
  content: string;
  priority?: string;
  status?: string;
}

export type AcpUpdate =
  | { sessionUpdate: "ce_ade_rules"; rules: string[]; skills?: string[] }
  | { sessionUpdate: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk"; content: AcpContent }
  | {
      sessionUpdate: "tool_call" | "tool_call_update";
      toolCallId: string;
      title?: string;
      kind?: string;
      status?: string;
      content?: AcpToolContent[];
      locations?: AcpToolLocation[];
      rawInput?: unknown;
      rawOutput?: unknown;
      /** Local file URLs, or inline image data for private chats. */
      images?: string[];
      _meta?: Record<string, unknown>;
    }
  | { sessionUpdate: "plan"; entries: AcpPlanEntry[] }
  | { sessionUpdate: string; [key: string]: unknown };

/** Usage an adapter reports in `usage_update` or a prompt result. Adapters differ in key style, so every field is optional. */
export interface AcpUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  thought_tokens?: number;
  reasoning_tokens?: number;
  cached_read_tokens?: number;
  cache_read_input_tokens?: number;
  cached_write_tokens?: number;
  cache_creation_input_tokens?: number;
  [key: string]: unknown;
}

/** Token counts for one turn or a sum of turns. `null` means the agent did not report that count. */
export interface TokenUsage {
  input: number | null;
  output: number | null;
  total: number | null;
  thought: number | null;
  cachedRead: number | null;
  cachedWrite: number | null;
}

/** Context occupancy from the latest `usage_update`. Not a token total. */
export interface ContextWindow {
  used: number;
  size: number;
}

export interface ChatCost {
  amount: number;
  currency: string;
}

/**
 * Where a turn's information came from.
 * `context` and `media` were attached by the user, `skill` was injected into the prompt,
 * and the rest came from the agent's tool calls.
 */
export type ChatSourceKind = "context" | "media" | "read" | "edit" | "search" | "web" | "skill";

export interface ChatSource {
  kind: ChatSourceKind;
  label: string;
  /** Project-relative or absolute file path. */
  path?: string;
  url?: string;
  line?: number;
  /** Times this source was used. */
  count: number;
}

export interface TurnStats {
  turnId: string;
  startedAt: number;
  durationMs: number;
  /** `null` while the turn runs. */
  status: TurnStatus | null;
  stopReason: string | null;
  model: string | null;
  thinking: string | null;
  /** First 160 characters of the user's message. */
  prompt: string;
  usage: TokenUsage;
  cost: ChatCost | null;
  /** Tool calls by ACP tool kind. */
  toolCalls: Record<string, number>;
  permissionRequests: number;
  sources: ChatSource[];
}

/** Saved stats for one chat. */
export interface ChatStats {
  version: 1;
  agent: string;
  session: string;
  turns: TurnStats[];
  context: ContextWindow | null;
  /** Session cost from the latest `usage_update`. Adapters report it as a running total. */
  cost: ChatCost | null;
  updatedAt: number;
}

export interface AgentQuestionOption {
  label: string;
  description?: string;
  recommended: boolean;
}

export interface AgentQuestionItem {
  id: string;
  question: string;
  options: AgentQuestionOption[];
  multiSelect: boolean;
}

export type AgentPermissionRequest = {
  turnId: string | null;
  requestId: string;
  project?: string | null;
  agent?: string | null;
  session?: string | null;
  source?: "acp" | "task";
  toolCall: { toolCallId?: string; title?: string; kind?: string; rawInput?: unknown } | null;
  prompt: string;
  /** Why this call is waiting, such as Always Ask, Custom Rule, or Custom Policy. */
  reason?: string;
};

export interface AgentQuestionRequest {
  requestId: string;
  turnId: string | null;
  project: string;
  agent: string | null;
  session: string | null;
  title?: string | null;
  questions: AgentQuestionItem[];
}

export interface AgentQuestionAnswer {
  id: string;
  question: string;
  selected: string[];
  other?: string | null;
}
