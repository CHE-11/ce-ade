import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm } from "@tauri-apps/plugin-dialog";
import type { Command } from "./commands";
import { agentServiceStatus, prepareAgentClose, stopAgentService } from "./agent-client";
import { askDaemonClose } from "./daemon-close";
import { newWindow, windowActivity, runaway } from "./git-client";
import { messageOf } from "./tree";
import { flushWorkspaceState } from "./workspace-state";
import type { WindowMode } from "../../../types/git";

type Report = (message: string) => void;

export function newWindowCommand(mode: WindowMode, report: Report): Command {
  return {
    id: "new-window", label: "New Window", group: "File", global: true,
    keybinding: "Mod+Alt+Shift+N",
    run: () => { void newWindow(mode).catch(error => report(messageOf(error))); },
  };
}

export function installWindowClose(busy: () => boolean, confirmFiles: () => Promise<boolean>, report: Report) {
  const appWindow = getCurrentWindow();
  let closing = false;
  const stop = appWindow.onCloseRequested(async event => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    try {
      const activity = await windowActivity();
      const check = new CustomEvent("check-window-close", {
        cancelable: true, detail: { dirty: activity.unsavedDraft, exiting: activity.lastWorkspace },
      });
      const idle = window.dispatchEvent(check);
      let daemonTurns = 0;
      try {
        daemonTurns = (await agentServiceStatus()).turns;
      } catch {
        daemonTurns = 0;
      }
      if (!idle || (daemonTurns === 0 && !activity.lastWorkspace && (activity.busy || busy()))) {
        report("Finish or cancel active conversations before closing this window.");
        return;
      }
      if (check.detail.dirty && !await confirm("Discard unsaved drafts or Chat Mode documents and close this window?")) return;
      if (!await confirmFiles()) return;
      const choice = daemonTurns > 0 ? await askDaemonClose(daemonTurns) : null;
      if (choice === "cancel") return;
      if (activity.lastWorkspace) await runaway("exit");
      if (choice) {
        if (choice === "kill") await stopAgentService();
        await prepareAgentClose(choice === "keep");
      }
      const saves = [flushWorkspaceState()];
      window.dispatchEvent(new CustomEvent("flush-chat-layout", { detail: saves }));
      await Promise.all(saves);
      await appWindow.destroy();
    } catch (error) {
      report(messageOf(error));
    } finally {
      closing = false;
    }
  });
  return () => { void stop.then(unlisten => unlisten()); };
}
