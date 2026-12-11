import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installAgentAlertAudio } from "./lib/agent-alerts";
import { applyAppearance, readAppearance } from "./lib/appearance";
import { installDevConsole } from "./lib/dev-feedback";
import { installInputGate } from "./lib/input-gate";
import { installDisableInputSuggestions } from "./lib/disable-input-suggestions";
import { applyExplorerMetrics, readExplorerMetrics } from "./lib/explorer-metrics";
import { applyStatusBarMetrics, readStatusBarMetrics } from "./lib/status-bar-metrics";
import { applyTerminalMetrics, readTerminalMetrics } from "./lib/terminal-metrics";
import { applyZoom, readZoom } from "./lib/zoom";
import { WorkbenchPage } from "./pages/Workbench.page";
import "./index.css";

installDisableInputSuggestions();
installInputGate();
installAgentAlertAudio();

if (import.meta.env.DEV) {
  installDevConsole();
}

const appearance = readAppearance();
applyAppearance(appearance.theme, appearance.colorMode);
applyZoom(readZoom());
applyExplorerMetrics(readExplorerMetrics());
applyTerminalMetrics(readTerminalMetrics());
applyStatusBarMetrics(readStatusBarMetrics());

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element is missing");
}

createRoot(root).render(
  <StrictMode>
    <WorkbenchPage />
  </StrictMode>,
);
