import {validCatalog,validConfig,type CatalogPacket} from "./capabilities";
import type { Delta } from "./stream";
import type { RemoteDecision, RemoteTurnConfiguration, ComputerTask, ComputerReport, ExchangeFile } from "../../../../types/git";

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
  kind: "offer"; workspace?:string; config?:RemoteTurnConfiguration; returnFor?: string; conversation?: string; task?: ComputerTask; id: string; files: ExchangeFile[]; prompt: string; responses: boolean;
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
    case "provider": return "The Agent needs a provider. Check its CLI and Agent settings.";
    default: return "";
  }
}
export function directText(rules: Rules, status: AgentReadiness | undefined, hasFiles: boolean) {
  return !hasFiles && rules.sendPrompt === "allow" && status?.chats === "allow" &&
    rules.receiveResponse !== "ask" && (rules.receiveResponse === "deny" || status.replies !== "ask");
}
export function githubOwner(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(value) && !value.includes("--");
}

export function githubRepository(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [owner, repo, extra] = value.split("/");
  return githubOwner(owner) && extra === undefined && !!repo && /^[a-z0-9._-]{1,100}$/i.test(repo)
    && repo !== "." && repo !== ".." && !/\.git$/i.test(repo);
}

export type Capabilities = { kind: "capabilities"; version: 2; github?: true; provider: string; edit: boolean; activity: boolean; sync: boolean; check: boolean; commit: boolean; push: boolean };
export type Progress = { changes?:{files:ExchangeFile[];deleted:string[]}; kind: "progress"; problem?:string; id: string; seq: number; text: string; stages: string[]; model?: string; edit?: boolean; report?: ComputerReport; status: "queued" | "running" | "done" | "failed" | "cancelled" };
export type WorkspaceFrame = {kind:"workspace"; version:1; id:string; body:unknown};
export type Packet = WorkspaceFrame | {kind:"fetchChanges";id:string} | {kind:"decisions";id:string;pending:RemoteDecision[]}
  | {kind:"decide";id:string;request:string;choice:"once"|"deny"|"answer";answers:(string|null)[]|null}
  | CatalogPacket | Delta | Offer | AgentReadiness | Capabilities | Progress
  | { kind: "reuseFiles" }
  | { kind: "streamOptions"; version: 1 }
  | { kind: "replay"; id: string; after: number }
  | { kind: "chunk"; id: string; index: number; offset: number; data: string }
  | { kind: "ready"; id: string; step: number; reused?: number[] }
  | { [K in Control]: { kind: K; id: string } }[Control]
  | { kind: "receipt"; id: string; responses: boolean; config?: RemoteTurnConfiguration }
  | { kind: "response"; id: string; seq: number; status: "running" | "done" | "failed"; text: string };

export function transferProgress(files: ExchangeFile[], bytes: number, reused: number[] = []) {
  const cached = new Set(reused);
  let remaining = bytes;
  for (const index of cached) remaining -= files[index]?.size ?? 0;
  return files.map((file,index) => {
    if (cached.has(index) || !file.size) return 100;
    const amount = Math.min(Math.max(0, remaining), file.size);
    remaining -= amount;
    return Math.floor(100 * amount / file.size);
  });
}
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
  if (p.kind==="catalog") return validCatalog(p);
  if (p.kind === "streamOptions") return p.version===1 && Object.keys(p).length===2;
  if (p.kind === "reuseFiles") return Object.keys(p).length === 1;
  if (p.kind === "readiness") {
    const rule = (v: unknown) => v === "allow" || v === "ask" || v === "deny";
    return Object.keys(p).length === 4 && rule(p.replies) && rule(p.files) &&
      (rule(p.chats) || p.chats === "inbox" || p.chats === "provider");
  }
  if (p.kind === "capabilities") return p.version === 2 &&
    (p.github === undefined || (p.github === true && p.sync === true)) &&
    Object.keys(p).length === 9 + Number(p.github === true) &&
    ["", "codex", "claude"].includes(p.provider) && [p.edit,p.activity,p.sync,p.check,p.commit,p.push].every(v => typeof v === "boolean");
  if (typeof p.id !== "string" || !uuid.test(p.id)) return false;
  const keys = Object.keys(p).length;
  switch (p.kind) {
    case "workspace":return keys===4 && p.version===1 && !!p.body && typeof p.body==="object";
    case "replay": return keys===3 && integer(p.after);
    case "fetchChanges":return keys===2;
    case "decide":
      return keys===5 && typeof p.request==="string" && p.request.length>0 && p.request.length<=128 &&
        ["once","deny","answer"].includes(p.choice) && (p.answers===null || p.choice==="answer" &&
        Array.isArray(p.answers) && p.answers.length>0 && p.answers.length<=6 && p.answers.every(a=>a===null || typeof a==="string" && a.length<=8000));
    case "decisions":
      return keys===3 && Array.isArray(p.pending) && p.pending.length<=32 && JSON.stringify(p.pending).length<100000 &&
        new Set(p.pending.map(d=>d?.id)).size===p.pending.length &&
        p.pending.every(d=>d && typeof d.id==="string" && d.id.length>0 && d.id.length<=128 && Object.keys(d).length===2 &&
        (typeof d.prompt==="string" && d.prompt.length<=4096 || Array.isArray(d.questions) && d.questions.length>0 && d.questions.length<=6 &&
          d.questions.every(q=>q && typeof q.id==="string" && typeof q.question==="string" && typeof q.multiSelect==="boolean" &&
          Array.isArray(q.options) && q.options.every(o=>o && typeof o.label==="string" && typeof o.recommended==="boolean" &&
            (o.description==null || typeof o.description==="string")))));
    case "delta": return (keys===5 && p.stages===undefined || keys===6 && Array.isArray(p.stages) && p.stages.length<=48 && p.stages.every(s=>typeof s==="string" && s.length<=120)) && integer(p.seq) && integer(p.after) && p.seq>p.after && typeof p.delta==="string" && p.delta.length<=262144;
    case "progress":
      return Object.keys(p).every(k=>["changes","kind","id","seq","status","text","stages","model","edit","report","problem"].includes(k)) &&
        (!p.changes || p.status==="done" && Object.keys(p.changes).length===2 && Array.isArray(p.changes.files) &&
          p.changes.files.length<=maxFiles && p.changes.files.every(validFile) && sizeOf(p.changes.files)<=maxMiB*1048576 &&
          Array.isArray(p.changes.deleted) && p.changes.deleted.length<=maxFiles &&
          p.changes.deleted.every(name=>typeof name==="string" && name.length<=480)) &&
        (p.problem==null || typeof p.problem==="string" && p.problem.length<=180) && integer(p.seq) && ["queued","running","done","failed","cancelled"].includes(p.status) &&
        typeof p.text === "string" && p.text.length <= 262144 && Array.isArray(p.stages) && p.stages.length <= 48 &&
        p.stages.every(s => typeof s === "string" && s.length <= 120) &&
        (p.model == null || typeof p.model === "string" && p.model.length <= 120) &&
        (p.edit == null || typeof p.edit === "boolean") &&
        (p.report == null || (Object.keys(p.report).every(k=>["head","branch","check","review","ready","attempts","behind"].includes(k)) &&
          (p.report.behind===undefined || integer(p.report.behind)) && (p.report.attempts===undefined || integer(p.report.attempts)) &&
          typeof p.report.head === "string" && /^[0-9a-f]{40,64}$/.test(p.report.head) &&
          typeof p.report.branch === "string" && p.report.branch.length < 256 &&
          [p.report.review,p.report.check].every(t => t == null || typeof t === "string" && t.length < 8192) &&
          (p.report.ready == null || typeof p.report.ready === "boolean")));
    case "offer":
      if (p.workspace!==undefined && (!p.conversation||!p.responses||typeof p.workspace!=="string"||!uuid.test(p.workspace)))return false;
      if (p.returnFor !== undefined && (typeof p.returnFor!=="string" || !uuid.test(p.returnFor) || p.prompt || p.conversation || !p.files?.length)) return false;
      if (p.conversation !== undefined && (!uuid.test(p.conversation) || !p.prompt)) return false;
      if (p.task !== undefined) {
        const b = p.task?.base;
        if (!p.conversation || !b || !["status","clone","pull","fresh","code","check","commit","publish"].includes(p.task.mode)
          || (p.task.retry!==undefined && (typeof p.task.retry!=="string" || !uuid.test(p.task.retry)))
          || Object.keys(p.task).length !== (p.task.retry ? 3 : 2) || typeof b.dirty !== "boolean"
          || (b.github !== undefined && !githubRepository(b.github))
          || Object.keys(b).length !== 4 + Number(b.github !== undefined)
          || typeof b.branch !== "string" || b.branch.length > 255 || !/^[0-9a-f]{64}$/.test(b.remote)
          || !/^[0-9a-f]{40,64}$/.test(b.head)) return false;
      }
      if(p.config!==undefined && (!validConfig(p.config)||!p.responses||!p.conversation)) return false;
      return keys === 5 + Number(!!p.workspace) + Number(!!p.config) + Number(!!p.returnFor) + Number(!!p.conversation) + Number(!!p.task) && Array.isArray(p.files) && p.files.length <= maxFiles && p.files.every(validFile) &&
        sizeOf(p.files) <= maxMiB * 1048576 && typeof p.prompt === "string" && p.prompt.length <= 30000 &&
        (p.prompt ? !!p.prompt.trim() : p.files.length > 0) && typeof p.responses === "boolean";
    case "chunk": return keys === 5 && integer(p.index) && integer(p.offset) &&
      typeof p.data === "string" && p.data.length <= chunkBytes * 4 / 3;
    case "ready": return integer(p.step) && (keys === 3 && p.reused === undefined ||
      keys === 4 && p.step === 0 && Array.isArray(p.reused) && p.reused.length <= maxFiles &&
      p.reused.every((n,k) => integer(n) && n < maxFiles && (!k || n > p.reused![k-1])));
    case "receipt": return typeof p.responses==="boolean" &&
      (p.config===undefined ? keys===3 : keys===4 && p.responses && validConfig(p.config));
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
// The repository list may contain siblings when the workspace has several roots.
export function connectedRepositories(project: string, repos: string[]) {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(project);
  function canonical(path: string) {
    const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
    return windows ? normalized.toLowerCase() : normalized;
  }
  const root = canonical(project);
  const seen = new Set([root]);
  return repos.filter(path => {
    const candidate = canonical(path);
    if (seen.has(candidate) || !candidate.startsWith(root + "/") ||
        candidate.split("/").some(part => part === ".." || part === ".")) return false;
    seen.add(candidate);
    return true;
  });
}

export function ownerKey(project: string, agent: string, session: string, recordId?: string | null) {
  return JSON.stringify([project, agent, session, recordId ?? null]);
}
