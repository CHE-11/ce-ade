export type TerminalKeyAction = "copy" | "paste" | "pass";

export function terminalKeyAction(input: {
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  shift: boolean;
  code: string;
  hasSelection: boolean;
}): TerminalKeyAction {
  if (!input.ctrl || input.alt || input.meta || input.shift) {
    return "pass";
  }
  if (input.code === "KeyC") {
    return input.hasSelection ? "copy" : "pass";
  }
  if (input.code === "KeyV") {
    return "paste";
  }
  return "pass";
}
