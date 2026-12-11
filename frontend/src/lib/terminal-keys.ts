export type TerminalKeyAction = "copy" | "paste" | "find" | "find-next" | "find-previous" | "pass";

export function terminalKeyAction(input: {
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  shift: boolean;
  code: string;
  hasSelection: boolean;
}): TerminalKeyAction {
  if (input.alt) return "pass";
  const mod = input.ctrl || input.meta;
  if (mod && !input.shift && input.code === "KeyF") return "find";
  if (!mod && input.code === "F3") return input.shift ? "find-previous" : "find-next";
  if (!input.ctrl || input.meta || input.shift) return "pass";
  if (input.code === "KeyC") return input.hasSelection ? "copy" : "pass";
  if (input.code === "KeyV") return "paste";
  return "pass";
}
