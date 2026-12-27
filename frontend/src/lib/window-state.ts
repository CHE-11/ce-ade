export function initialMode(label: string) {
  if (label.startsWith("workspace-dashboard-")) return "dashboard";
  if (label.startsWith("workspace-chat-")) return "chat";
  if (label.startsWith("workspace-knowledge-")) return "knowledge";
  return "agent";
}

export function startupState<T>(secondary: boolean, saved: T) {
  return secondary ? null : saved;
}

// Ignore late transcript deliveries after a different conversation takes focus.
export function currentDelivery(expected: string, current: string, writer: boolean) {
  return expected === current && !writer;
}
