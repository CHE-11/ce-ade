import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TopBar } from "@/components/TopBar";
import { useWriter, WriterNotice } from "@/components/ConversationWriter";
import { installWindowClose, newWindowCommand } from "@/lib/window-lifecycle";
import { connect, windowActivity } from "@/lib/git-client";
import { useKeybindings } from "@/lib/commands";
import { shortcutBinding } from "@/lib/shortcuts";
import { initialMode } from "@/lib/window-state";
import { flushWorkspaceState, loadWorkspaceState, readState, writeState } from "@/lib/workspace-state";
import { readTextFile, writeTextFile } from "@/lib/workbench-client";

declare const TEST_PROJECT: string;
const label = getCurrentWindow().label;
let original: number;
const noop = () => {};
let failure = "";
let blocked: ((message: string) => void) | undefined;
installWindowClose(() => false, async () => true, message => {
  if (blocked) blocked(message);
  else failure = message;
});
window.addEventListener("unhandledrejection", e => { failure = String(e.reason); });

function Fixture() {
  const [mode, setMode] = useState(initialMode(label));
  const [id, setId] = useState("");
  const [value, setValue] = useState("");
  const access = useWriter(id ? { kind: "chat", folder: "fixture", id } : null, false, value, setValue);
  const open = newWindowCommand(mode, message => { failure = message; });
  useKeybindings([{ ...open, keybinding: shortcutBinding(open.id, {}) }]);

  useEffect(() => {
    async function check(action: string) {
      if (failure) throw Error(failure);
      switch (action) {
        case "ready": return "ready";
        case "mode": return document.getElementById("top-bar-mode")!.textContent;
        case "toggle": document.getElementById("top-bar-mode")!.click(); break;
        case "shortcut":
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "N", code: "KeyN", ctrlKey: true, altKey: true, shiftKey: true, bubbles: true }));
          break;
        case "new": document.getElementById("top-bar-new-window")!.click(); break;
        case "maximize": case "minimize": document.getElementById("top-bar-" + action)!.click(); break;
        case "save":
          writeState("layout", label === "main" ? "primary" : "secondary");
          await flushWorkspaceState();
          return readState("layout", "fresh");
        case "read": return readState("layout", "fresh");
        case "load-file": original = (await readTextFile(TEST_PROJECT, "shared.txt")).mtimeMs; break;
        case "write-file":
          return (await writeTextFile({ project: TEST_PROJECT, path: "shared.txt", text: label,
            encoding: "utf-8", eol: "lf", expectedMtimeMs: original })).conflict ? "conflict" : "saved";
        case "shared": case "independent": setId(action); break;
        case "publish": setValue("from-" + label); break;
        case "value": return value;
        case "connect": return String(await connect({ action: "state", passive: true }).catch(String));
        case "busy": {
          const { busy } = await windowActivity();
          if (busy) {
            const rejection = new Promise<string>(resolve => { blocked = resolve; });
            document.getElementById("top-bar-close")!.click();
            const message = await rejection;
            blocked = undefined;
            if (!message.includes("active conversations")) throw Error(message);
          }
          return String(busy);
        }
        case "status": return access.error ? "blocked" : access.writable ? "writer" : "reader";
        case "take": document.getElementById("ownership-take")!.click(); break;
        default: throw Error(action);
      }
      return "ok";
    }
    Object.assign(window, { checkFixture: (action: string, reply: string) =>
      check(action).then(result => emit(reply, result), error => emit(reply, "error:" + error)) });
  });
  return <>
    <TopBar chatMode={mode === "chat"} onToggleMode={() => setMode(mode === "chat" ? "agent" : "chat")}
      onNewWindow={open.run} active={null} onQuickOpen={noop} onDeepSearch={noop}
      canDeepSearch={false} onCommands={noop} />
    <WriterNotice id="ownership" access={access} />
  </>;
}

void loadWorkspaceState().then(() => createRoot(document.getElementById("root")!).render(<Fixture />));
