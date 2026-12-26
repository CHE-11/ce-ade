const COMPUTER_TOOL = /(ce-ade-computer|screen_info|screenshot_screen|list_windows|screenshot_window|focus_window|launch_program|mouse_move|mouse_click|mouse_drag|mouse_scroll|keyboard_type|keyboard_press|wait_computer)/i;

type ComputerToolItem = {
  kind: string;
  turnId: string;
  title?: string;
  toolKind?: string;
  rawInput?: unknown;
};

type ComputerSession = {
  running?: { turnId: string } | null;
  items?: ComputerToolItem[];
};

function toolText(item: ComputerToolItem) {
  const input = typeof item.rawInput === "string" ? item.rawInput : JSON.stringify(item.rawInput ?? "");
  return `${item.title ?? ""} ${item.toolKind ?? ""} ${input}`;
}

/** True while this chat's current turn is using desktop computer-use tools. */
export function computerUseInAction(session: ComputerSession | null | undefined) {
  if (!session?.running || !session.items) return false;
  const turnId = session.running.turnId;
  return session.items.some((item) => item.kind === "tool" && item.turnId === turnId && COMPUTER_TOOL.test(toolText(item)));
}
