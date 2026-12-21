// Disposable reviewer only. No path from a tool call reaches a filesystem API.
// The host supplies immutable text and, optionally, one pre-authorized action
// with no arguments. This module cannot mint grants or open a path itself.
import {isolatedThreadEvidence} from "./paseo-profile-guard.mjs";

const read = "read_snapshot";
const create = "create_approved_file";

export function fileToolSpecs() {
  return [read,create].map(name=>{
    const properties = {name:{type:"string"}};
    if (name === create) properties.text = {type:"string"};
    return {
      type:"function", name, deferLoading:false,
      description:name === read ? "Read one supplied text snapshot." : "Request one approved file creation.",
      inputSchema:{type:"object",properties,required:Object.keys(properties),additionalProperties:false},
    };
  });
}

function validName(name) {
  // Logical keys only, including on Windows. Never fold case or expand aliases.
  return typeof name === "string" && /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,126}\.txt$/u.test(name);
}

function validText(text) {
  return typeof text === "string" && Buffer.byteLength(text) <= 64 * 1024;
}

const result = (success,text) => ({success,contentItems:[{type:"inputText",text}]});
const denied = () => result(false,"Denied");
const validId = id => typeof id === "string" && !!id.trim() && id.length <= 256;

// The caller owns one app-server connection, one isolated thread and one turn.
// Require both the RPC reply and the matching turn notification before dispatch.
export function fileToolSession(start,cwd,snapshots,grant) {
  if (!Object.values(isolatedThreadEvidence(start,cwd)).every(Boolean))
    throw Error("Unverified reviewer");
  const thread = start.thread.id;
  const files = new Map(snapshots);
  for (const [name,text] of files) {
    if (!validName(name) || !validText(text)) throw Error("Invalid text snapshot");
  }
  if (grant && (!validName(grant.name) || files.has(grant.name) ||
      !validText(grant.text) || typeof grant.commit !== "function"))
    throw Error("Invalid creation grant");
  let action = grant && Object.freeze({...grant});
  const calls = new Set();
  const requests = new Set();
  let reply,started,closed = false;
  function revoke() {
    closed = true;
    action = undefined;
    files.clear();
  }
  function requireOwner(ok) {
    if (closed || !ok) {
      revoke();
      throw Error("Lost file tool ownership");
    }
  }
  return {
    acknowledge(turn) {
      requireOwner(!reply && validId(turn?.id) && turn.status === "inProgress" &&
        (!started || started === turn.id));
      reply = turn.id;
    },
    started(params) {
      requireOwner(!started && params?.threadId === thread && validId(params.turn?.id) &&
        params.turn.status === "inProgress" && (!reply || reply === params.turn.id));
      started = params.turn.id;
    },
    handle({id,method,params}) {
      requireOwner(method === "item/tool/call" && (Number.isSafeInteger(id) || validId(id)) &&
        !requests.has(id) && !!reply && reply === started && params?.threadId === thread &&
        params.turnId === reply && validId(params.callId) && !calls.has(params.callId) &&
        calls.size < 32 && params.namespace == null);
      requests.add(id);
      calls.add(params.callId);
      const args = params.arguments;
      if (!args || typeof args !== "object" || Array.isArray(args) ||
          !Object.hasOwn(args,"name") || !validName(args.name)) return denied();
      if (params.tool === read && Object.keys(args).length === 1 && files.has(args.name))
        return result(true,files.get(args.name));
      if (params.tool !== create || !action || Object.keys(args).length !== 2 ||
          !Object.hasOwn(args,"text") || args.name !== action.name || args.text !== action.text)
        return denied();
      const {commit} = action;
      action = undefined;
      // A failed or asynchronous commit cannot be retried on this grant.
      try {
        return commit() === true ? result(true,"Created") : denied();
      } catch {
        return denied();
      }
    },
    finish(params) {
      requireOwner(!!reply && reply === started && params?.threadId === thread &&
        params.turn?.id === reply && params.turn.status === "completed" && !params.turn.error);
      revoke();
    },
    revoke,
  };
}
