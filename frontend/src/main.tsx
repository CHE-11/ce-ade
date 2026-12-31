import { getCurrentWindow } from "@tauri-apps/api/window";
import { resourceSnapshot } from "./lib/performance/resource-tracker";
import { installProfiler, profiling, sample } from "./lib/performance/profiler";
import { invoke } from "./lib/performance/ipc";
import { Profiler, StrictMode, useEffect } from "react";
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
import { devPairLaunch, takeCliOpen } from "./lib/git-client";
import { installDevPair } from "./lib/dev-pair-runtime";
import { DaemonCloseHost } from "./components/Dialogs/DaemonCloseDialog";
import "./index.css";

installDisableInputSuggestions();
installInputGate();
installProfiler(resourceSnapshot);
const label = getCurrentWindow().label;
const floating = label.startsWith("float-browser-");
const settings = label.startsWith("settings-");
const modes = label.startsWith("modes-");
const deferredWorkspace = label.startsWith("workspace-");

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

const app = createRoot(root);

function RevealWindow() {
  useEffect(() => {
    const host = getCurrentWindow();
    // Hidden webviews may suspend animation frames. Yield after the first themed commit.
    const timer = window.setTimeout(() => {
      void host.show().then(() => host.setFocus()).catch(error => console.warn("Could not reveal window", error));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  return null;
}

async function startWindow() {
  // Each native window has its own JS runtime. Only load the requested surface.
  if (settings) {
    const { SettingsWindow } = await import("./components/Settings/SettingsWindow");
    app.render(<SettingsWindow />);
    return;
  }
  if (modes) {
    const { ModesWindow } = await import("./components/Modes/ModesWindow");
    app.render(<ModesWindow />);
    return;
  }
  if (floating) {
    const { BrowserWindow } = await import("./components/Editor/BrowserWindow");
    app.render(<BrowserWindow />);
    return;
  }
  const [{ WorkbenchPage }, { installBrowserWindows }] = await Promise.all([
    import("./pages/Workbench.page"),
    import("./components/Editor/BrowserWindow"),
  ]);
  if (import.meta.env.DEV && label === "main") {
    const launch = await devPairLaunch();
    if (launch) installDevPair(await (await import("./lib/dev-pair")).startPair(launch));
  }
  const launches = await takeCliOpen();
  installAgentAlertAudio();
  installBrowserWindows();
  const workbench = <WorkbenchPage launches={launches} />;
  app.render(<StrictMode>
    {profiling ? (
      <Profiler id="workbench" onRender={(_, phase, duration, __, start) => sample("react." + phase, start, duration)}>
        {workbench}
      </Profiler>
    ) : workbench}
    <DaemonCloseHost />
    {deferredWorkspace && <RevealWindow />}
  </StrictMode>);
}

void startWindow().catch(error => {
  // After a failed module import there is no mounted React tree for HMR to refresh.
  if (import.meta.env.DEV) import.meta.hot?.on("vite:beforeUpdate", () => window.location.reload());
  app.render(<>
    <p id="startup-error">{String(error)}</p>
    {import.meta.env.DEV && <button id="startup-retry" onClick={() => window.location.reload()}>Reload window</button>}
    {(settings || modes || deferredWorkspace) && <RevealWindow />}
  </>);
});
