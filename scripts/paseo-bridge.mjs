import { createPaseoClient } from "@getpaseo/client";
import { isAbsolute } from "node:path";

// Probe only. Use the exact disposable directory instead of workspace_roots,
// which can include parent checkouts. Do not mix profiles with sandbox_mode.
export function probeProvider(cwd) {
  if (!isAbsolute(cwd)) throw Error("Expected an absolute test directory");
  const filesystem = `{ ":root" = "deny", ":minimal" = "read", ${JSON.stringify(cwd)} = "read" }`;
  return {
    command: ["codex", "-c", "default_permissions=ce-ade-probe",
      "-c", "permissions.ce-ade-probe.filesystem=" + filesystem,
      "-c", "permissions.ce-ade-probe.network.enabled=false"],
    paseoTools: {enabled:false},
  };
}

// The probe accepts credentials only from its local launcher. A read-only
// sandbox alone does not enforce ce-ade project boundaries.
export function localClient(status, endpoint, password, create = createPaseoClient) {
  const port = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(endpoint)?.[1];
  if (!port || Number(port) > 65535 || status.listen !== endpoint ||
      !status.serverId || status.daemonVersion !== "0.22.1" || !password) {
    throw Error("Unexpected daemon endpoint, identity or version");
  }
  return create({url: "ws://" + endpoint + "/ws", password});
}

export async function discoverCodex(client, cwd) {
  await client.providers.waitForReady();
  const result = await client.providers.listModels("codex");
  if (!result.models?.length || !result.models[0].id) throw Error("No Codex models returned");
  const provider = "codex/" + result.models[0].id;
  const modes = await client.providers.listModes("codex");
  const controls = await client.providers.listControls({cwd, provider});
  return {provider, count:result.models.length, models:result.models.map(m => m.id), modes:modes.modes.map(m => m.id),
    controls:controls.controls.map(c => c.key)};
}

// A deadline bounds local observation, including refresh and subscription
// disposal. It never implies that the provider has stopped the turn.
export async function observeTurn(agent, prompt, onEvent, { signal, timeoutMs = 45000, owner } = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const cancel = () => rejectAbort(stop.reason);
  stop.throwIfAborted();
  stop.addEventListener("abort", cancel, {once:true});
  const bounded = operation => Promise.race([operation, aborted]);
  let sub;
  let delivery = Promise.resolve();
  let failure;
  let accepting = true;
  try {
    if (owner) {
      const snapshot = await bounded(agent.refresh());
      verifyAgent(agent, snapshot?.agent, owner);
    }
    stop.throwIfAborted();
    sub = agent.timeline.subscribe(event => {
      if (!accepting || stop.aborted) return;
      delivery = delivery.then(async () => {
        if (!failure && !stop.aborted) await onEvent(event);
      }).catch(error => { failure = error || Error("Timeline callback failed"); });
    });
    await bounded(sub.ready);
    stop.throwIfAborted();
    const reply = await bounded(agent.run(prompt, {timeoutMs}));
    if (reply.status !== "idle") throw Error("Codex turn ended with status " + reply.status);
    return reply.lastMessage;
  } finally {
    try {
      if (sub) await bounded(sub.release());
      accepting = false;
      await bounded(delivery);
      if (failure) throw failure;
    } finally {
      accepting = false;
      stop.removeEventListener("abort", cancel);
    }
  }
}

export function verifyAgent(agent, snapshot, { id, serverId, cwd, provider, scoped, denialProbe, approvalProbe }) {
  const options = agent.options;
  const policyMatches = scoped
    ? options?.sandbox_mode === undefined && options?.sandbox_workspace_write === undefined
    : options?.sandbox_mode === "read-only";
  if (!snapshot || !id || !serverId || !cwd || agent.address.serverId !== serverId ||
      agent.id !== id || snapshot.id !== id || snapshot.cwd !== cwd ||
      snapshot.provider !== "codex" || provider !== "codex/" + snapshot.model ||
      !policyMatches || options?.approval_policy !== (denialProbe || approvalProbe ? "on-request" : "never")) {
    throw Error("Codex session ownership or policy changed");
  }
}
