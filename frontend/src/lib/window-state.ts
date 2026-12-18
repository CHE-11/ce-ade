export function initialMode(label: string) {
  return label.startsWith("workspace-chat-") ? "chat" : "agent";
}

export function startupState<T>(secondary: boolean, saved: T) {
  return secondary ? null : saved;
}

// Ignore late transcript deliveries after a different conversation takes focus.
export function currentDelivery(expected: string, current: string, writer: boolean) {
  return expected === current && !writer;
}
