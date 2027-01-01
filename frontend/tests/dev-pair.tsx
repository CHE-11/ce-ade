import { createRoot } from "react-dom/client";
import { ConnectPanel } from "@/components/Panels/ConnectPanel/ConnectPanel";
import { RemoteWorkbench } from "@/components/Panels/ConnectPanel/RemoteWorkbench";
import { ProjectsPanel } from "@/components/Panels/ProjectsPanel/ProjectsPanel";
import { ConnectRuntime } from "@/components/Panels/ConnectPanel/ConnectRuntime";
import { applyAppearance } from "@/lib/appearance";
import { monaco } from "@/lib/monaco/setup";
import { useConnect } from "@/lib/stores/connect";
import { useProjects } from "@/lib/stores/projects";
import { ProjectsTreeSettings } from "@/components/Panels/ProjectsPanel/ProjectsTreeSettings";
import { readProjectsTreeView } from "@/components/Panels/ProjectsPanel/projects-tree-view";
import { useEditor } from "@/lib/stores/editor";
import { openBridge, share, shared } from "./dev-pair-ipc";
import "@/index.css";

type Args = { role: "controller" | "agent"; port: number; key: string; relay: string; relayKey: string; project: string };

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const get = (id: string) => document.getElementById(id);
// An error while rendering empties the page, which says nothing about the cause.
const errors: string[] = [];
async function until<T>(description: string, test: () => T, timeout = 20000): Promise<NonNullable<T>> {
  const end = performance.now() + timeout;
  for (;;) {
    const value = test();
    check(!errors.length, "The page failed while waiting for " + description + ". " + errors.join(" | "));
    if (value) return value as NonNullable<T>;
    const alerts = Array.from(document.querySelectorAll("[role=alert]"), alert => alert.textContent).join(" | ");
    check(performance.now() < end, "Timed out waiting for " + description + ". " + alerts
      + " " + JSON.stringify({ ...useConnect.getState().view, invite: undefined }));
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const usable = (id: string) => {
  const element = get(id);
  return element?.getClientRects().length && !element.matches(":disabled") ? element : null;
};
async function press(id: string) {
  const element = await until(id, () => usable(id));
  element.dispatchEvent(new PointerEvent("click", { pointerType: "mouse", bubbles: true, cancelable: true }));
}
async function fill(id: string, value: string) {
  const input = await until(id, () => usable(id)) as HTMLInputElement;
  if (input.isContentEditable) {
    input.focus();
    input.innerText = value;
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    return;
  }
  const kind = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
async function choose(id: string, value: string) {
  const select = await until(id, () => usable(id)) as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Every control stays inside the pane and has a name, in both themes and at each width. */
function layout(host: HTMLElement, sample: string, widths = [264, 720]) {
  const colors = new Set<string>();
  for (const mode of ["light", "dark"] as const) {
    applyAppearance("zinc", mode);
    colors.add(getComputedStyle(get(sample)!).color);
    for (const width of widths) {
      host.style.width = width + "px";
      const bounds = host.getBoundingClientRect(), place = mode + " " + width + "px ";
      for (const element of host.querySelectorAll<HTMLElement>("button, select, textarea, input, svg[role=img]")) {
        if (!element.getClientRects().length || element.closest(".monaco-editor")) continue;
        const box = element.getBoundingClientRect();
        check(box.width && box.left >= bounds.left - 1 && box.right <= bounds.right + 1, place + "clipped " + element.id);
        check(element.textContent?.trim() || element.getAttribute("aria-label") || element.getAttribute("aria-labelledby")
          || (element as HTMLInputElement).labels?.length, "Unnamed control " + element.id);
      }
      check(host.scrollWidth <= host.clientWidth + 1, place + "overflow");
    }
  }
  check(colors.size === 2, "The theme did not reach " + sample);
}

async function setup(host: HTMLElement, name: string, relay: string) {
  await until("the relay form", () => get("connect-settings-relay"));
  layout(host, "connect-name");
  await fill("connect-settings-relay", relay);
  await fill("connect-settings-name", name);
  await press("connect-settings-save");
  await until("the saved relay", () => !get("connect-settings") && get("connect-name")?.textContent === name);
}

async function agent(host: HTMLElement, args: Args) {
  useEditor.setState({ project: args.project });
  await until("the panel", () => get("connect-host-toggle"));
  check(get("connect-host-toggle")!.matches(":disabled"), "Remote access needs a relay first");
  await setup(host, "Office workstation with a long name", args.relay);
  await press("connect-host-toggle");
  await until("the question for the relay key", () => get("connect-host-register-key"));
  check(get("connect-host-pair")?.matches(":disabled"), "Pairing was offered without a relay connection");
  layout(host, "connect-name");
  await fill("connect-host-register-key", args.relayKey);
  await press("connect-host-register-save");
  await until("the relay connection", () => get("connect-host-status")?.textContent?.includes("Ready"));
  check(get("connect-host-projects-path-0")?.textContent?.endsWith("Agent"), "The open project was not shared");
  await press("connect-host-pair");
  const code = () => get("connect-host-invite-code")?.textContent;
  const first = await until("the invitation", code);
  check(get("connect-host-invite-qr"), "The invitation has no QR code");
  layout(host, "connect-name");
  await choose("connect-host-invite-access", "edit");
  await until("a new code for the other access", () => code() && code() !== first);
  share({ code: code() });

  const match = await until("the request", () => get("connect-request-match")?.textContent);
  check(await until("the code of the other window", () => shared.match) === match, "The windows show different codes");
  check(get("connect-request-title")?.textContent === "Allow Laptop?" && get("connect-request-copy")?.textContent?.includes("Chats and edits"),
    "The request does not say who gets what");
  layout(host, "connect-name");
  await press("connect-request-allow");
  const row = await until("the paired device", () => useConnect.getState().view?.devices[0]);
  const id = "connect-host-" + row.id;
  await until("its connection", () => get(id + "-online"));
  layout(host, "connect-name");
  await until("the remote work", () => shared.worked, 60000);
  await choose(id + "-access", "chat");
  await until("the lower access", () => useConnect.getState().view?.devices[0].access === "chat");
  share({ lowered: true });
  await until("the read-only view", () => shared.readOnly);
  await press(id + "-forget");
  await press(id + "-confirm-confirm");
  await until("the removed device", () => !get(id));
  share({ removed: true });
  await until("the end of the other window", () => shared.done);
  await press("connect-host-toggle");
  await until("the end of remote access", () => useConnect.getState().view?.status === "off");
}

async function checkComputerViews(computer: string, chat: string, projectPath: string) {
  const original = useProjects.getState().projects;
  const local = { id: "fixture-local-project", name: "Controller", path: projectPath, paths: [], localPath: true, pinned: false, lastOpenedAt: 0 };
  useProjects.setState({ projects: [local] });
  const pane = get("fixture-projects")!;
  const localRow = () => pane.querySelector<HTMLElement>('[data-project-id="fixture-local-project"]');
  const mode = async (id: "flat" | "grouped" | "selector") => {
    if (!get("projects-tree-settings-popover")) await press("projects-tree-settings");
    await press("projects-tree-settings-computer");
    await press("projects-tree-settings-computer-" + id);
    await until("saved " + id, () => readProjectsTreeView().computerView === id);
    await until("closed computer settings", () => !get("projects-tree-settings-popover"));
  };
  check(readProjectsTreeView().computerView === "selector", "Computer view must start with the selector");
  await mode("flat");
  const caption = await until("remote computer under the project", () => pane.querySelector<HTMLElement>('[id^="project-computer-name-"]'));
  check(!get("projects-host") && localRow() && !localRow()!.querySelector('[id^="project-computer"]'), "Local projects must have no computer caption");
  check(caption.textContent?.includes("Office workstation") && caption.parentElement?.querySelector("svg"), "Missing the computer name or icon");
  for (const theme of ["light", "dark"] as const) {
    applyAppearance("zinc", theme);
    for (const width of [196, 420]) {
      pane.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      const bounds = caption.getBoundingClientRect();
      check(bounds.width > 0 && bounds.right <= pane.getBoundingClientRect().right && bounds.top >= caption.closest('[data-project-id]')!.getBoundingClientRect().top,
        "Flat computer name clipped at " + width + " in " + theme);
    }
  }
  pane.style.width = "";
  await mode("grouped");
  const prefix = "projects-computer-" + computer;
  const toggle = await until("Agent group", () => get(prefix + "-toggle"));
  check(get("projects-computer-local-projects")?.contains(localRow()) && get(prefix + "-projects")?.contains(get(chat)), "Projects grouped under the wrong computer");
  for (const theme of ["light", "dark"] as const) {
    applyAppearance("zinc", theme);
    for (const width of [196, 420]) {
      pane.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      check(toggle.scrollWidth <= toggle.clientWidth + 1 && get(prefix + "-name")!.clientWidth > 0,
        "Computer group clipped at " + width + " in " + theme);
    }
  }
  pane.style.width = "";
  await press(toggle.id);
  await until("only the Agent collapsed", () => localRow() && !get(chat) && toggle.getAttribute("aria-expanded") === "false");
  toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  await until("reopened Agent group", () => get(chat));
  await press("projects-collapse-all");
  await until("both groups collapsed", () => !get(chat) && !localRow() && toggle.getAttribute("aria-expanded") === "false");
  await press("projects-expand-all");
  await until("both groups expanded", () => get(chat) && localRow());
  await press("projects-return-local");
  await until("background Agent projects", () => !get("projects-host-view") && get(chat) && localRow());
  await press(chat);
  await until("the draft reopened from the other computer", () => get("daemon-agent-input")?.textContent === "unsubmitted draft");
  check(useConnect.getState().remote === computer, "The chat opened on the wrong computer");
  await mode("selector");
  await until("the restored selector", () => get("projects-host") && !localRow() && get(chat));
  useProjects.setState({ projects: original });
}

async function controller(host: HTMLElement, args: Args) {
  const menu = document.createElement("div");
  menu.id = "fixture-settings";
  const settings = createRoot(menu);
  settings.render(<ProjectsTreeSettings anchor={{ x: 0, y: 0 }} view={readProjectsTreeView()} singleOpen={false}
    onClose={() => {}} onView={() => {}} onSingleOpen={() => {}} />);
  const choice = await until("computer settings", () => get("projects-tree-settings-computer"));
  check(choice.matches(":disabled"), "Computer view needs a relay");
  await setup(host, "Laptop", args.relay);
  check(choice.matches(":disabled"), "Computer view needs a paired Agent");
  settings.unmount();
  await fill("connect-control-code", "123");
  await press("connect-control-join");
  await until("what is wrong with the code", () => get("connect-control-error")?.textContent?.includes("9-digit"));
  await fill("connect-control-code", await until("the code", () => shared.code as string));
  await press("connect-control-join");
  share({ match: await until("the match", () => get("connect-control-match")?.textContent) });
  layout(host, "connect-name");

  // Pairing leads straight to the other computer.
  let dialog = await until("the remote workspace", () => document.querySelector<HTMLElement>("#projects-host-view"));
  await until("its projects", () => usable("daemon-new"));
  layout(dialog, "daemon-new", [264, 720, 1080]);
  dialog.style.width = "720px";
  await press("daemon-new-agent-picker");
  await until("provider choices before creating", () => get("daemon-new-agent-picker-menu")?.textContent?.toLowerCase().includes("fake"));
  await press("daemon-new-agent-picker");
  await press("daemon-new");
  await until("a new chat", () => usable("daemon-agent-picker") && get("daemon-agent-transcript"));
  const tree = get("projects-list")!;
  const selectedChat = () => tree.querySelector<HTMLElement>('[id^="project-chat-"][role=treeitem][aria-selected=true]');
  const selectedRow = await until("the selected chat under its project", selectedChat);
  check(!!get("projects-header") && !!tree.querySelector('[data-project-id][aria-current=true]'),
    "The shared project must use the standard Projects tree");
  check(!get("daemon-agent-sidebar") && !get("daemon-chat-header") && !get("daemon-navigation"), "Separate workspace chrome is still visible");
  check(!dialog.closest("dialog") && !!get("daemon-agent-composer-box"), "The chat should use the editor composer");
  const tab = await until("the selected editor tab", () => dialog.querySelector<HTMLElement>('.editor-tab[aria-selected=true]'));
  check(tab.textContent === selectedRow.querySelector('[id^="project-chat-name"]')?.textContent, "The tab and chat titles differ");
  await press("projects-collapse-all");
  await until("collapsed chat rows", () => !selectedChat());
  await press("projects-expand-all");
  await until("expanded chat rows", selectedChat);
  await press(tab.querySelector<HTMLButtonElement>('[id^="editor-tab-close"]')!.id);
  await until("the closed tab", () => !get("daemon-agent-panel"));
  const chatRow = await until("the saved chat in Projects", () => get(selectedRow.id));
  chatRow.focus();
  chatRow.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await until("the chat reopened from Projects", () => selectedChat() && usable("daemon-agent-picker"));
  await press("daemon-agent-picker");
  await until("provider choices", () => get("daemon-agent-picker-menu")?.textContent?.toLowerCase().includes("fake"));
  await press("daemon-agent-picker");
  await press("daemon-agent-model");
  await press("daemon-agent-model-option-0");
  await press("daemon-agent-thinking");
  await press("daemon-agent-thinking-high");
  await press("daemon-agent-work-mode");
  await press("daemon-agent-work-mode-plan");
  await until("Plan mode", () => get("daemon-agent-work-mode-label")?.textContent === "Plan");
  await fill("daemon-agent-input", "unsubmitted draft");
  await until("the draft", () => usable("daemon-agent-send"));
  const shortcut = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, code: "Key" + key.toUpperCase(), ctrlKey: true, bubbles: true, cancelable: true });
    get("daemon-agent-input")!.dispatchEvent(event);
    check(event.defaultPrevented, "The editor ignored Ctrl+" + key);
  };
  const editorTabs = () => dialog.querySelectorAll<HTMLElement>(".editor-tab");
  shortcut("n");
  await until("a second chat tab", () => editorTabs().length === 2 && usable("daemon-agent-picker"));
  check(!get("daemon-agent-input")?.textContent?.includes("unsubmitted draft"), "A new tab inherited another chat's draft");
  editorTabs()[0].click();
  await until("the first tab's draft", () => get("daemon-agent-input")?.textContent === "unsubmitted draft");
  editorTabs()[1].click();
  await until("the second tab", () => editorTabs()[1].getAttribute("aria-selected") === "true");
  shortcut("w");
  await until("return to the first tab", () => editorTabs().length === 1 && get("daemon-agent-input")?.textContent === "unsubmitted draft");
  const computer = useConnect.getState().remote;
  await checkComputerViews(computer, selectedRow.id, args.project);
  dialog = get("projects-host-view")!;
  const selector = get("projects-host")!;
  const key = (key: string) => selector.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  check(selector.getAttribute("role") === "combobox" && get("projects-host-count")?.textContent === "2", "Include this computer and the Agent");
  const attention = () => get("projects-host-attention-number")?.textContent;
  await until("the initial request count", () => attention() === "0");
  selector.focus();
  key("Enter");
  const list = await until("the computer list", () => get("projects-host-list"));
  const projects = get("fixture-projects")!;
  for (const theme of ["light", "dark"] as const) {
    applyAppearance("zinc", theme);
    for (const width of [196, 420]) {
      projects.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      check(selector.scrollWidth <= selector.clientWidth + 1 && list.scrollWidth <= list.clientWidth + 1,
        "Computer counts or names overflow at " + width + " in " + theme);
      check(get("projects-host-label")!.clientWidth > 0 && list.getBoundingClientRect().right <= innerWidth,
        "Computer list or selection clipped at " + width + " in " + theme);
    }
  }
  projects.style.width = "";
  key("Escape");
  await until("focus after Escape", () => document.activeElement === selector && selector.getAttribute("aria-expanded") === "false");
  key("Enter");
  await until("the reopened computer list", () => selector.getAttribute("aria-expanded") === "true");
  key("Home");
  await until("the local option", () => selector.getAttribute("aria-activedescendant") === "projects-local");
  key("Enter");
  await until("the local workbench", () => !get("projects-host-view"));
  check(!!get("projects-header") && !!get("projects-list") && !get(selectedRow.id), "The local tree kept the Agent's chats");
  await press("connect-control-" + computer + "-open");
  dialog = await until("the reopened computer", () => get("projects-host-view"));
  dialog.style.width = "720px";
  await until("the restored draft", () => get("daemon-agent-input")?.textContent === "unsubmitted draft" && usable("daemon-agent-send"));
  check(get("daemon-agent-work-mode-label")?.textContent === "Plan" &&
    get("daemon-agent-thinking-label")?.textContent === "High" &&
    get("daemon-agent-model")?.textContent?.includes("fixture"), "Lost the chat controls on return");
  get("daemon-agent-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
  await until("keyboard mode cycling", () => get("daemon-agent-work-mode-label")?.textContent !== "Plan");
  await press("daemon-agent-work-mode");
  await press("daemon-agent-work-mode-agent");
  await fill("daemon-agent-input", "say Connected\nask edit ran.txt\nquestion Continue?\nsay Finished");
  check(document.activeElement === get("daemon-agent-input"), "The message field should have focus");
  await press("daemon-agent-send");
  await until("the approval", () => usable("daemon-decision-0-once"));
  await until("one waiting approval", () => attention() === "1");
  await press("projects-needs-attention");
  await until("the chat in Needs Attention", () => get(selectedRow.id)?.getAttribute("aria-selected") === "true");
  await press("projects-needs-attention");
  layout(dialog, "daemon-new", [264, 720, 1080]);
  await press("daemon-decision-0-once");
  await until("the question", () => usable("daemon-decision-0-submit"));
  await press("projects-host");
  await press("projects-local");
  await until("a question on the other computer", () => !get("projects-host-view") && attention() === "1");
  await press("projects-host");
  const option = "projects-remote-" + computer;
  await until("the count per computer", () => get(option + "-attention-number")?.textContent === "1"
    && get("projects-local-attention-number")?.textContent === "0");
  await press(option);
  dialog = await until("the computer selected by pointer", () => get("projects-host-view"));
  dialog.style.width = "720px";
  await until("the restored question", () => usable("daemon-decision-0-submit"));
  dialog.querySelector<HTMLInputElement>("#daemon-decision-0 input[type=radio]")!.click();
  await press("daemon-decision-0-submit");
  const transcript = () => get("daemon-agent-transcript")?.textContent ?? "";
  await until("the finished reply", () => transcript().includes("Finished") && !get("daemon-agent-stop"));

  await until("the request count to clear", () => attention() === "0");
  dialog.style.width = "1080px";
  check(get("daemon-files-tab")?.getAttribute("aria-pressed") === "false", "Files should not replace or split the chat by default");
  await press("daemon-files-tab");
  const file = await until("the project's files beside the chat", () =>
    Array.from(dialog.querySelectorAll("button")).find(button => button.textContent === "README.md"));
  file.click();
  const model = () => monaco.editor.getModels().find(model => model.uri.scheme === "ce-ade-remote");
  await until("the file", () => model()?.getValue().includes("Pair workspace"));
  layout(dialog, "daemon-new", [1080]);
  const chat = get("daemon-selected")!.getBoundingClientRect(), editor = dialog.querySelector('[id$="-editor-0"]')!.getBoundingClientRect();
  check(editor.width > 300 && chat.left >= editor.right, "The file covers the chat");
  model()!.setValue("Edited from the Controller\n");
  const save = () => dialog.querySelector<HTMLButtonElement>('[id$="-save"]:enabled');
  (await until("a file to save", save)).click();
  await until("the saved file", () => dialog.textContent?.includes("README.md · Saved"));

  share({ drop: true });
  await fill("daemon-agent-input", "say After the reconnect");
  await until("the reconnect", () => usable("daemon-agent-send"));
  await press("daemon-agent-send");
  await until("a reply after the reconnect", () => transcript().split("After the reconnect").length > 2 && !get("daemon-agent-stop"));
  await until("an end to the errors of the lost connection", () => !get("daemon-chat-error"));
  share({ worked: true });
  await until("the lower access", () => shared.lowered);
  await until("a file that cannot be edited", () => !dialog.querySelector('[id$="-save"]') && dialog.textContent?.includes("Read only"));
  share({ readOnly: true });
  await until("the removal", () => shared.removed);
  await until("the reason", () => /no longer has access/.test(get("daemon-status")?.textContent ?? ""));
  dialog.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, key: "ArrowLeft", bubbles: true, cancelable: true }));
  await until("the return to this computer", () => !get("projects-host-view"));
  layout(host, "connect-name");
  const row = useConnect.getState().view!.devices[0];
  await press("connect-control-" + row.id + "-forget");
  await press("connect-control-" + row.id + "-confirm-confirm");
  await until("the forgotten computer", () => get("connect-control-hint"));
  share({ done: true });
}

function Workbench() {
  const computer = useConnect(state => state.view?.devices.find(device => device.id === state.remote && device.role === "agent"));
  const paired = useConnect(state => state.view?.devices.some(device => device.role === "agent"));
  return <>
    <ConnectRuntime/>
    <div id="fixture-local" className={computer ? "hidden" : "contents"}><ConnectPanel/></div>
    {paired && <div id="fixture-workbench" className="flex min-h-0 flex-1">
      <aside id="fixture-projects" className="flex w-64 shrink-0 flex-col"><ProjectsPanel sidebar visible onAddProject={() => {}}/></aside>
      <main id="fixture-editor" className="flex min-h-0 flex-col">{computer && <RemoteWorkbench computer={computer}/>}</main>
    </div>}
  </>;
}

export async function run(args: Args) {
  addEventListener("error", event => errors.push(String(event.error?.stack ?? event.message)));
  const start = performance.now();
  await openBridge(args.port, args.key);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "flex h-screen flex-col bg-zinc-950 text-zinc-100";
  createRoot(host).render(<Workbench/>);
  await (args.role === "agent" ? agent : controller)(host, args);
  return { [args.role]: Math.round(performance.now() - start) };
}
