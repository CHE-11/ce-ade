// Tools operate on host-supplied snapshots. No model path reaches a filesystem API.
import {isolatedThreadEvidence} from "./paseo-profile-guard.mjs";

const read = "read_snapshot";
const create = "create_approved_file";

export function fileToolSpecs(project = false) {
  const specs = [read,create].map(name=>{
    const properties = {name:{type:"string"}};
    if (name === create) properties.text = {type:"string"};
    return {
      type:"function", name, deferLoading:false,
      description:name === read ? "Read one supplied text snapshot." : "Request one approved file creation.",
      inputSchema:{type:"object",properties,required:Object.keys(properties),additionalProperties:false},
    };
  });
  if (project) {
    for (const [name,description,keys] of [
      ["list_files","List supplied files under a directory. Use an empty name for all files.",["name"]],
      ["search_files","Find supplied files containing literal text.",["text"]],
      ["edit_approved_file","Apply an approved full text replacement.",["name","text"]],
      ["patch_approved_file","Replace one unique exact text match.",["name","before","text"]],
    ]) {
      specs.push({type:"function",name,description,deferLoading:false,
        inputSchema:{type:"object",required:keys,additionalProperties:false,
          properties:Object.fromEntries(keys.map(key=>[key,{type:"string"}]))}});
    }
  }
  return specs;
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

// Names are logical, case-sensitive keys below a host-assigned project label.
// Each commit closure must atomically verify the original target and contents.
export const logical = name => typeof name === "string" && name.length <= 512 &&
  name.normalize("NFC") === name && name.split("/").every(part =>
    /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) && !/[. ]$/.test(part) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));

export function projectFileSession(start,cwd,{roots,active}) {
  return ownedSession(start,cwd,()=>{
    const files = new Map();
    const grants = new Map();
    const names = new Set();
    const schemas = new Map(fileToolSpecs(true).map(s=>[s.name,s.inputSchema.required]));
    for (const {label,access,entries} of roots) {
      if (!logical(label) || label.includes("/") || names.has(label.toUpperCase()) ||
          !["read","edit"].includes(access)) throw Error("Invalid project");
      names.add(label.toUpperCase());
      for (const {path,text,approval} of entries) {
        const key = label + "/" + path;
        if (!logical(path) || names.has(key.toUpperCase()) ||
            (text !== undefined && !validText(text))) throw Error("Invalid snapshot");
        names.add(key.toUpperCase());
        if (text !== undefined) files.set(key,text);
        if (!approval) continue;
        const {tool,before,text:next,expires,commit} = approval;
        if (access !== "edit" || !validText(next) || !Number.isSafeInteger(expires) ||
            typeof commit !== "function" || ![create,"edit_approved_file","patch_approved_file"].includes(tool) ||
            (tool === create) !== (text === undefined)) throw Error("Invalid approval");
        let updated = next;
        if (tool === "patch_approved_file") {
          if (!validText(before) || !before || !text.includes(before) ||
              text.indexOf(before) !== text.lastIndexOf(before)) throw Error("Ambiguous patch");
          updated = text.replace(before,()=>next);
          if (!validText(updated)) throw Error("Oversized patch");
        } else if (before !== undefined) throw Error("Unexpected patch");
        grants.set(key,{tool,before,next,updated,expires,commit});
      }
    }
    let revoked = false;
    function revoke() { revoked = true; files.clear(); grants.clear(); }
    return {revoke,handle({tool,arguments:a}) {
      try {
        if (revoked || active() !== true) { revoke(); return denied(); }
        const keys = schemas.get(tool);
        if (!keys || !a || typeof a !== "object" || Array.isArray(a) ||
            Object.keys(a).length !== keys.length ||
            !keys.every(k=>Object.hasOwn(a,k) && validText(a[k]))) return denied();
        if (tool === "list_files" || tool === "search_files") {
          const list = tool === "list_files";
          if (list ? a.name !== "" && !logical(a.name) : !a.text) return denied();
          const matches = [];
          for (const [key,value] of files) {
            if (list ? !a.name || key.startsWith(a.name + "/") : value.includes(a.text)) matches.push(key);
            if (matches.length === 100) break;
          }
          return result(true,JSON.stringify(matches));
        }
        if (tool === read) return files.has(a.name) ? result(true,files.get(a.name)) : denied();
        const grant = grants.get(a.name);
        if (!grant || grant.tool !== tool || grant.next !== a.text ||
            grant.before !== a.before || Date.now() >= grant.expires) return denied();
        grants.delete(a.name);
        if (grant.commit() !== true) { revoke(); return denied(); }
        files.set(a.name,grant.updated);
        return result(true,"Applied");
      } catch { revoke(); return denied(); }
    }};
  });
}

// The caller owns one app-server connection, one isolated thread and one turn.
// Require both the RPC reply and the matching turn notification before dispatch.
export function fileToolSession(start,cwd,snapshots,grant) {
  return ownedSession(start,cwd,()=>snapshotTools(snapshots,grant));
}

function snapshotTools(snapshots,grant) {
  const files = new Map(snapshots);
  for (const [name,text] of files) {
    if (!validName(name) || !validText(text)) throw Error("Invalid text snapshot");
  }
  if (grant && (!validName(grant.name) || files.has(grant.name) ||
      !validText(grant.text) || typeof grant.commit !== "function"))
    throw Error("Invalid creation grant");
  let action = grant && Object.freeze({...grant});
  return {
    revoke() { action = undefined; files.clear(); },
    handle(params) {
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
      try {
        return commit() === true ? result(true,"Created") : denied();
      } catch {
        return denied();
      }
    },
  };
}

// A private exchange is bound by the host to one active ce-ade turn.
// Provider IDs are checked by ownedSession and cannot select a host session.
export function nativeFileSession(start,cwd,{session,turnId,exchange}) {
  if (!validId(session) || !validId(turnId) || typeof exchange !== "function")
    throw Error("Missing native turn");
  const schemas = new Map(fileToolSpecs(true).map(spec=>[spec.name,spec.inputSchema.required]));
  const controller = new AbortController();
  const {signal} = controller;
  return ownedSession(start,cwd,()=>({
    revoke:()=>controller.abort(),
    async handle({callId,tool,arguments:args}) {
      const keys = schemas.get(tool);
      if (!keys || !args || typeof args !== "object" || Array.isArray(args) ||
          Object.keys(args).length !== keys.length ||
          !keys.every(key=>Object.hasOwn(args,key) && validText(args[key])) ||
          (keys.includes("name") && !(tool === "list_files" && args.name === "") && !logical(args.name)) ||
          (tool === "search_files" && !args.text)) return denied();
      try {
        const frame = {session,turnId,callId,tool,arguments:{...args}};
        const text = await exchange(frame,signal);
        return !signal.aborted && validText(text) ? result(true,text) : denied();
      } catch {
        return denied();
      }
    },
  }));
}

function ownedSession(start,cwd,makeTools) {
  if (!Object.values(isolatedThreadEvidence(start,cwd)).every(Boolean))
    throw Error("Unverified reviewer");
  const thread = start.thread.id;
  const tools = makeTools();
  const calls = new Set();
  const requests = new Set();
  let reply,started,closed = false;
  function revoke() {
    closed = true;
    tools.revoke();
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
      return tools.handle(params);
    },
    finish(params) {
      requireOwner(!!reply && reply === started && params?.threadId === thread &&
        params.turn?.id === reply && params.turn.status === "completed" && !params.turn.error);
      revoke();
    },
    revoke,
  };
}
