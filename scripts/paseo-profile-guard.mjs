import {win32} from "node:path";

export function checkConfiguration(config,cwd) {
  const profile = config?.permissions?.["ce-ade-probe"];
  const fs = profile?.filesystem;
  const extraEntries = Object.entries(fs ?? {}).filter(([key,value])=>{
    if ([":root",":minimal",cwd].includes(key)) return false;
    // Codex serializes optional scan depth even when no glob is configured.
    return !(key === "glob_scan_max_depth" && (value === null || Number.isSafeInteger(value) && value > 0));
  });
  return {
    extraEntries:extraEntries.length,
    rootDenied:fs?.[":root"] === "deny",
    directoryReadable:fs?.[cwd] === "read",
    exactScope:fs?.[":minimal"] === "read" && !extraEntries.length &&
      profile.network?.enabled === false && profile.extends == null,
  };
}

export function threadFailure(error) {
  if (!error) return "policy-mismatch";
  const message = typeof error.message === "string" ? error.message : "";
  if (/windows\.allow_mxc\s*=\s*false/i.test(message)) return "mxc-prohibited";
  if (message.includes("cannot locate required Windows platform directory")) return "platform-error";
  if (message.includes("requires effective `:root` read access")) return "root-required";
  return "thread-error";
}

// Only use stderr to explain a failed startup. Warnings are never evidence
// of successful initialization, policy selection or enforcement.
export function startupFailure(stderr) {
  const reason = threadFailure({message:stderr});
  return reason === "thread-error" ? "startup-error" : reason;
}

// Confirms the isolated reviewer contract. The host must separately check
// all dynamic tools it supplies. Never qualify a shell-enabled agent here.
export function isolatedThreadEvidence(result,cwd) {
  const empty = value => Array.isArray(value) && value.length === 0;
  return {
    isolated:result?.isolatedDynamicTools === true,
    ephemeral:result?.thread?.ephemeral === true,
    noEnvironments:empty(result?.thread?.environments),
    noInstructions:empty(result?.instructionSources),
    selected:result?.activePermissionProfile?.id === "ce-ade-probe" &&
      result.activePermissionProfile.extends === null,
    identity:typeof result?.thread?.id === "string" && !!result.thread.id.trim() &&
      result.cwd === cwd && result.thread.cwd === cwd,
    readOnly:result?.sandbox?.type === "readOnly" && result.sandbox.networkAccess === false,
    neverApprove:result?.approvalPolicy === "never",
  };
}

// These overrides can attach a different environment or introduce additional
// access even when the legacy sandbox setting hasn't changed.
function changesAccess(params) {
  return ["sandbox","sandboxPolicy","permissions","environments","runtimeWorkspaceRoots",
    "approvalsReviewer","selectedCapabilityRoots","dynamicTools","isolatedDynamicTools"]
    .some(key=>params[key] != null);
}

// This is an admission check for the disposable Windows probe. It cannot
// establish actual filesystem isolation. The sibling read must still fail.
export function profileGuard(cwd) {
  let pending;
  let thread;
  let state = "new";
  const same = path => typeof path === "string" && path === cwd;
  if (!/^[a-z]:\\/i.test(cwd) || win32.normalize(cwd) !== cwd)
    throw Error("Expected a normalized Windows probe directory");

  function block() {
    state = "blocked";
    return false;
  }

  return {
    start(id, params) {
      if (state !== "new" || !(Number.isSafeInteger(id) || typeof id === "string" && id.length) ||
          !same(params?.cwd) || params.approvalPolicy !== "never" || changesAccess(params) ||
          params.config != null) return block();
      pending = id;
      state = "starting";
      return true;
    },
    response(msg) {
      if (state !== "starting" || msg?.id !== pending || msg.method != null) return;
      const result = msg.result;
      const sandbox = result?.sandbox;
      const access = sandbox?.readOnlyAccess;
      const roots = access?.readableRoots;
      const profiles = [result?.permissionProfile,result?.activePermissionProfile].filter(v=>v != null);
      const selected = profiles.map(p=>p.id);
      if (result?.permissions != null) selected.push(result.permissions);
      if (msg.error || typeof result?.thread?.id !== "string" || !result.thread.id.trim() ||
          !same(result.cwd) || result.approvalPolicy !== "never" ||
          (result.thread.cwd != null && !same(result.thread.cwd)) ||
          !selected.length || selected.some(id=>id !== "ce-ade-probe") || profiles.some(p=>p.extends != null) ||
          (result.runtimeWorkspaceRoots != null && (!Array.isArray(result.runtimeWorkspaceRoots) ||
            result.runtimeWorkspaceRoots.some(path=>!same(path)))) ||
          sandbox?.type !== "readOnly" || sandbox.networkAccess !== false ||
          access?.type !== "restricted" || !Array.isArray(roots) || roots.length !== 1 ||
          !same(roots[0])) return block();
      thread = result.thread.id;
      state = "verified";
      return true;
    },
    owns(id) {
      return (state === "verified" || state === "spent") && id === thread;
    },
    turn(params) {
      if (state !== "verified" || params?.threadId !== thread ||
          (params.cwd != null && !same(params.cwd)) ||
          (params.approvalPolicy != null && params.approvalPolicy !== "never") ||
          changesAccess(params) || params.config != null)
        return block();
      state = "spent";
      return true;
    },
  };
}
