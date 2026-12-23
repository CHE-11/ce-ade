// Node-only adapter. Resolve the public SDK from the workspace that pins it.
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { randomUUID } from "node:crypto";
export { createPaseoApi };

// Keep the same connection for the public agent API and the daemon's interrupt RPC.
export function createPaseoClient(config) {
  const daemon = new DaemonClient({...config, clientId:randomUUID(), clientType:"cli"});
  const api = createPaseoApi(daemon);
  return {...api, connect:() => daemon.connect(), getConnectionState:() => daemon.getConnectionState(),
    cancelAgent:id => daemon.cancelAgent(id),
    setModel:(id, model) => daemon.setAgentModel(id, model, {expectedProvider:"codex"}),
    setThinking:(id, level) => daemon.setAgentThinkingOption(id, level, {expectedProvider:"codex"}),
    close:async () => { try { await api.dispose(); } finally { await daemon.close(); } }};
}
export const paseoVersion = "0.22.3";
