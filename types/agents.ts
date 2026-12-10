export interface AgentRuntimeStatus {
  ready: boolean;
  acpxPath: string | null;
  acpxVersion: string | null;
  /** acpx is not installed and runs through `npx acpx@latest`. */
  viaNpx: boolean;
  nodePath: string | null;
  nodeVersion: string | null;
  builtinAgents: string[];
  message: string | null;
}

export interface AgentSession {
  recordId: string;
  name: string;
  cwd: string;
  closed: boolean;
  lastUsedAt: string | null;
  title: string | null;
  /** Short line for the latest request. Updated on every send. */
  requestSummary: string | null;
}

/** Local queue-owner health. `running` includes acpx's JSON `alive`. */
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

export interface PromptRequest {
  turnId: string;
  project: string;
  agent: string;
  session: string;
  recordId: string | null;
  prompt: string;
  permissionMode: string;
  policyJson: string;
  /** One-turn policy JSON for "Allow and retry". */
  policyOverride: string | null;
  model: string | null;
  /** Reasoning effort. Empty uses the agent's own default. */
  thinking: string | null;
  timeoutSecs: number;
  attachments: AgentAttachment[];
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

/** One NDJSON line from `acpx --format json`: an ACP JSON-RPC message. */
export interface AgentEvent {
  turnId: string;
  message: AcpMessage;
}

/** One agent-log line. `sent` is a command line or stdin body ce-ade gave acpx. */
export interface AgentLog {
  turnId: string;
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
      _meta?: Record<string, unknown>;
    }
  | { sessionUpdate: "plan"; entries: AcpPlanEntry[] }
  | { sessionUpdate: string; [key: string]: unknown };
