import { getCurrentWindow } from "@tauri-apps/api/window";
import { BrowserWindow, installBrowserWindows } from "./components/Editor/BrowserWindow";
import { resourceSnapshot } from "./lib/performance/resource-tracker";
import { installProfiler, profiling, sample } from "./lib/performance/profiler";
import { invoke } from "./lib/performance/ipc";
import { Profiler, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installAgentAlertAudio } from "./lib/agent-alerts";
import { applyAppearance, readAppearance } from "./lib/appearance";
import { installDevConsole } from "./lib/dev-feedback";
import { installInputGate } from "./lib/input-gate";
import { installDisableInputSuggestions } from "./lib/disable-input-suggestions";
import { applyExplorerMetrics, readExplorerMetrics } from "./lib/explorer-metrics";
import { applyProjectsMetrics, readProjectsMetrics } from "./lib/projects-metrics";
import { applySearchMetrics, readSearchMetrics } from "./lib/search-metrics";
import { applyStatusBarMetrics, readStatusBarMetrics } from "./lib/status-bar-metrics";
import { applyTerminalMetrics, readTerminalMetrics } from "./lib/terminal-metrics";
import { applyZoom, readBaseFont, readZoom } from "./lib/zoom";
import { SettingsWindow } from "./components/Settings/SettingsWindow";
import { WorkbenchPage } from "./pages/Workbench.page";
import "./index.css";

installDisableInputSuggestions();
installInputGate();
installProfiler(resourceSnapshot);
const label = getCurrentWindow().label;
const floating = label.startsWith("float-browser-");
const settings = label.startsWith("settings-");
if (!floating && !settings) {
  installAgentAlertAudio();
  installBrowserWindows();
}

if (import.meta.env.DEV) {
  installDevConsole();
  window.addEventListener("keydown", (event) => {
    const inTerminal = event.target instanceof Element && Boolean(event.target.closest(".xterm"));
    if (event.key === "F12" || (event.ctrlKey && event.shiftKey && event.code === "KeyI")) {
      event.preventDefault();
      void invoke("open_devtools").catch(() => undefined);
    } else if (!inTerminal && !event.altKey && !event.metaKey && (event.key === "F5" || (event.ctrlKey && !event.shiftKey && event.code === "KeyR"))) {
      event.preventDefault();
      window.location.reload();
    }
  });
}

const appearance = readAppearance();
applyAppearance(appearance.theme, appearance.colorMode);
applyZoom(readZoom(), readBaseFont());
applyProjectsMetrics(readProjectsMetrics());
applyExplorerMetrics(readExplorerMetrics());
applySearchMetrics(readSearchMetrics());
applyTerminalMetrics(readTerminalMetrics());
applyStatusBarMetrics(readStatusBarMetrics());

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element is missing");
}

createRoot(root).render(
  settings ? <SettingsWindow /> : floating ? <BrowserWindow /> : <StrictMode>
    {profiling ? (
      <Profiler id="workbench" onRender={(_, phase, duration, __, start) => sample("react." + phase, start, duration)}>
        <WorkbenchPage />
      </Profiler>
    ) : <WorkbenchPage />}
  </StrictMode>,
);
