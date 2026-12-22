import type { Root } from "react-dom/client";
import { FastToggle } from "../src/components/FastToggle";
import { ChatModeFastToggle } from "../src/components/ChatMode/Conversation/ChatModeFastToggle";
import { agentFast, supportsFast } from "../src/lib/fast-mode";
import styles from "../src/index.css?inline";

// Reuse the isolated Tauri review window before the synthetic swarm starts.
export async function checkFastToggle(root: Root, until: (test: () => boolean, message: string) => Promise<void>) {
  const rows = [{ agent: "codex", session: "ce-ade-models", cwd: "", models: [
    { id: "a", name: "A", fast: true }, { id: "b", name: "B", fast: false },
  ] }];
  const settings = { modelFast: { codex: { a: true } } };
  let changes = 0;
  const button = () => document.getElementById("test-fast") as HTMLButtonElement | null;
  const render = (model: string, override: boolean | null) => {
    root.render(<div id="fast-test-row" className="flex flex-wrap items-center gap-0.5" style={{ width: 180 }}>
      <style id="fast-test-style">{styles}</style>
      <button id="fast-test-model" style={{ width: 150 }}>Model</button>
      {supportsFast(rows, "codex", model) && <FastToggle id="test-fast"
        active={agentFast(settings, "codex", model, override)}
        onChange={value => { changes++; render(model, value); }} />}
    </div>);
  };
  render("a", null);
  await until(() => button()?.ariaPressed === "true", "Missing Fast default");
  const control = button()!;
  const row = control.parentElement!;
  if (row.scrollWidth > row.clientWidth || !control.offsetWidth) throw Error("Fast overflow");
  control.focus();
  control.click();
  await until(() => button()?.ariaPressed === "false", "Regular override ignored");
  if (changes !== 1 || document.activeElement !== control || control.tabIndex !== 0) throw Error("Fast focus or activation");
  render("b", null);
  await until(() => !button(), "Unsupported model shows Fast");
  render("a", null);
  await until(() => button()?.ariaPressed === "true", "Model default not restored");

  const models = [
    { id: "anthropic/claude-opus-5", name: "Opus", fast: true },
    { id: "moonshotai/kimi-k2.7-code", name: "Kimi", fast: true },
    { id: "moonshotai/kimi-k2.7-code-highspeed", name: "Kimi Highspeed" },
    { id: "google/gemini-3.6-flash", name: "Gemini", priority: true },
    { id: "test/normal", name: "Standard" },
  ];
  const chat = (model: string, active = false) => {
    root.render(<ChatModeFastToggle id="test-fast" models={models} model={model} active={active}
      onChange={(value, base) => chat(base ?? model, value)} />);
  };
  chat("anthropic/claude-opus-5");
  await until(() => button()?.ariaPressed === "false", "Missing Claude Fast control");
  button()!.click();
  await until(() => button()?.ariaPressed === "true", "AI Chat did not enable Fast");
  chat("test/normal", true);
  await until(() => !button(), "Unexpected Fast control for standard-only model");
  chat("moonshotai/kimi-k2.7-code-highspeed");
  await until(() => button()?.ariaPressed === "true", "Kimi Highspeed should already be Fast");
  button()!.click();
  await until(() => button()?.ariaPressed === "false", "Could not return to Kimi base model");
  chat("google/gemini-3.6-flash");
  await until(() => !!button()?.title.includes("priority processing"), "Missing Gemini priority control");
}
