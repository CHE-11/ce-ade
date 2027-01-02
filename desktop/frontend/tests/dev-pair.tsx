import { createRoot } from "react-dom/client";
import { AgentComposer } from "@/components/Agent/AgentComposer";
import { HostProviderPicker } from "@/components/Agent/AgentChat";
import { AgentSelectors, ComposerToolbarRow } from "@/components/Agent/AgentComposerToolbar";
import { QuotaContext } from "@/components/Agent/ComposerQuotas";
import { pickerLimits } from "@/lib/provider-usage";
import { domId } from "@/lib/tree";
import { useToasts } from "@/lib/stores/toasts";
import { useAgents, sessionKey } from "@/lib/stores/agents";
import { useAgentCatalog } from "@/lib/stores/agent-catalog";
import { ConnectPanel } from "@/components/Panels/ConnectPanel/ConnectPanel";
import { RemoteWorkbench } from "@/components/Panels/ConnectPanel/RemoteWorkbench";
import { ProjectsPanel } from "@/components/Panels/ProjectsPanel/ProjectsPanel";
import { ConnectRuntime } from "@/components/Panels/ConnectPanel/ConnectRuntime";
import { applyAppearance } from "@/lib/appearance";
import { monaco } from "@/lib/monaco/setup";
import { useConnect } from "@/lib/stores/connect";
import { useProjects } from "@/lib/stores/projects";
import { ProjectsTreeSettings } from "@/components/Panels/ProjectsPanel/ProjectsTreeSettings";
import { readProjectsTreeView, writeProjectsTreeView } from "@/components/Panels/ProjectsPanel/projects-tree-view";
import { BottomPanel } from "@/components/Panels/BottomPanel/BottomPanel";
import { SidePanel } from "@/components/Panels/SidePanel/SidePanel";
import { HostExplorerPanelView } from "@/components/Panels/ExplorerPanel/HostExplorerPanelView";
import { useLayout } from "@/lib/stores/layout";
import type { GitUi, Workspace } from "@/lib/use-git-ui";
import { useEditor } from "@/lib/stores/editor";
import { useHostFiles } from "@/lib/connect/host-files";
import { useComputers } from "@/lib/connect/computers";
import { usePrompts } from "@/lib/editor-actions";
import { useSettings } from "@/lib/stores/settings";
import { useSkills } from "@/lib/stores/skills";
import { openBridge, share, shared } from "./dev-pair-ipc";
import "@/index.css";

type Args = { role: "pilot" | "host"; port: number; key: string; relay: string; project: string; transfer?: { upload: string; download: string } };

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
    document.getSelection()?.collapse(input, input.childNodes.length);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    return;
  }
  const kind = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
async function checkRemoteMentions() {
  const saved = useSkills.getState().skills;
  const skill = { name: "react", folder: "web/react", description: "Review hooks", path: "", enabled: false,
    hasSkillFile: true, error: null, creator: null, importSource: null, userCreated: false };
  useSkills.setState({ skills: [
    { ...skill, id: "library/web/react", scope: "library" },
    { ...skill, id: "project/private", scope: "project", name: "repo-private" },
  ] });
  const input = get("daemon-agent-input")!;
  await fill(input.id, "@re");
  const file = await until("the Host's README", () =>
    get("daemon-mentions")?.querySelector<HTMLElement>('[title="README.md"]'));
  const popup = get("daemon-mentions")!;
  check(popup.getBoundingClientRect().bottom <= get("daemon-agent-composer-box")!.getBoundingClientRect().top,
    "Remote suggestions should float above the message box");
  check(file.querySelector("svg") && file.querySelector("mark") && file.textContent === "README.mdREADME.md",
    "File suggestions need an icon, highlighted filename and relative path");
  const first = get("daemon-mention-0")!;
  check(first.textContent?.includes("Every project/web/react") && first.textContent.includes("Review hooks") &&
    !popup.textContent?.includes("repo-private"), "Only the Pilot library belongs beside Host files");
  first.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  await until("a skill picked with the mouse", () => input.querySelector('[data-mention-token="skill:react"]'));
  await fill(input.id, "@README.md");
  await until("the file selected with the keyboard", () => get("daemon-mention-0")?.title === "README.md");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  await until("a quoted host-relative chip", () => input.querySelector<HTMLElement>("[data-mention-token]")?.dataset.mentionToken === '"README.md"');
  check(document.activeElement === input && !get("daemon-mentions"), "Picking a mention should keep focus and dismiss the list");
  useSkills.setState({ skills: saved });
}
async function choose(id: string, value: string) {
  const trigger = await until(id, () => usable(id));
  check(trigger.getAttribute("role") === "combobox", id + " should be a combobox");
  trigger.scrollIntoView({ block: "nearest" });
  await press(id);
  await press(id + "-" + value);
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
      if (usable("connect-host-projects-add")) {
        for (const part of ["projects", "pilots-heading", "startup"]) {
          check(getComputedStyle(get("connect-host-" + part)!).marginTop === "10px", place + "spacing above " + part);
        }
        const panel = get("connect-host")!.getBoundingClientRect();
        for (const part of ["login-label", "running"]) {
          const row = get("connect-host-" + part)!;
          const box = row.getBoundingClientRect();
          check(Math.abs(box.left + box.right - panel.left - panel.right) < 2 && getComputedStyle(row).textAlign === "center",
            place + "off-center " + part);
        }
        const pair = get("connect-host-pair")?.getBoundingClientRect();
        if (pair) check(Math.abs(pair.right - panel.right) < 1, place + "pairing action is not right aligned");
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
  await fill("connect-settings-companion", "https://phone.example.org");
  await fill("connect-settings-name", name);
  await press("connect-settings-save");
  await until("the saved relay", () => !get("connect-settings") && get("connect-name")?.textContent === name);
}

async function checkHost(host: HTMLElement, args: Args) {
  useEditor.setState({ project: args.project });
  await until("the panel", () => get("connect-host-toggle"));
  check(get("connect-host-title")?.textContent === "Host · Allow remote access", "The Host controls sharing");
  check(get("connect-host-toggle")!.matches(":disabled"), "Remote access needs a relay first");
  await setup(host, "Office workstation with a long name", args.relay);
  await press("connect-host-toggle");
  await until("the computer ID action", () => get("connect-host-register-copy"));
  check(get("connect-host-pair")?.matches(":disabled"), "Pairing was offered without a relay connection");
  layout(host, "connect-name");
  await press("connect-host-register-retry");
  await until("the relay connection", () => get("connect-host-status")?.textContent?.includes("Ready"));
  check(get("connect-host-projects-path-0")?.textContent?.endsWith("Host"), "The open project was not shared");
  const picker = get("connect-host-projects-add")!;
  check(picker.getAttribute("role") === "combobox" &&
    picker.getBoundingClientRect().bottom <= get("connect-host-projects-path-0")!.getBoundingClientRect().top,
    "The project picker should be above the shared projects");
  const original = useProjects.getState().projects;
  useProjects.setState({ projects: [{ id: "fixture-host", name: "Host", path: args.project,
    paths: [], localPath: true, pinned: false, lastOpenedAt: 0 }] });
  const key = (key: string, target = picker) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  await press(picker.id);
  await until("the folder option", () => get(picker.id + "-browse-icon"));
  check(!get(picker.id + "-fixture-host"), "The picker offered an already shared project");
  key("Escape");
  await until("focus back on the project picker", () => picker.getAttribute("aria-expanded") === "false" && document.activeElement === picker);
  await press("connect-host-projects-remove-0");
  await until("the last project removed", () => !get("connect-host-projects-path-0"));
  check(get("connect-host-pair")?.matches(":disabled"), "Pairing needs a shared project");
  const hostProject = useProjects.getState().projects[0];
  useProjects.setState({ projects: [hostProject, { ...hostProject, id: "other", name: "Another project with a very long name",
    path: args.project + "-other" }] });
  key("ArrowDown");
  const search = await until("project search", () => get(picker.id + "-search"));
  check(document.activeElement === search, "Opening the picker should focus project search");
  const option = picker.id + "-fixture-host";
  check(get(option + "-path")?.textContent === args.project && get(picker.id + "-other"), "Project paths or choices missing");
  layout(host, "connect-name");
  await fill(search.id, "hoST");
  await until("only the matching project", () => !get(picker.id + "-other") && search.getAttribute("aria-activedescendant") === option);
  key("Enter", search);
  await until("the project shared again", () => get("connect-host-projects-path-0") && usable("connect-host-pair"));
  check(document.activeElement === picker, "Choosing a project should restore picker focus");
  useProjects.setState({ projects: [hostProject] });
  const { loaded, projects } = useProjects.getState();
  useProjects.setState({ loaded: true });
  await press("connect-host-projects-all");
  await until("all projects shared", () => useConnect.getState().view?.shareAll && !get("connect-host-projects-add") && !get("connect-host-projects-list"));
  await press("connect-host-projects-toggle");
  await until("expanded shared projects", () => get("connect-host-projects-path-0"));
  layout(host, "connect-name");
  useProjects.setState({ projects: [{ ...projects[0], localPath: false }] });
  await until("a project without a local folder removed", () => !get("connect-host-projects-path-0"));
  useProjects.setState({ projects });
  await until("new local project shared automatically", () => get("connect-host-projects-path-0"));
  useProjects.setState({ projects: [] });
  await until("automatic share removed", () => !get("connect-host-projects-path-0"));
  await press("connect-host-projects-all");
  await until("manual share restored", () => get("connect-host-projects-path-0") && get("connect-host-projects-add"));
  useProjects.setState({ projects: original, loaded });
  await press("connect-host-pair");
  const code = () => get("connect-host-invite-code")?.textContent;
  const first = await until("the invitation", code);
  check(get("connect-host-invite-qr"), "The invitation has no QR code");
  layout(host, "connect-name");
  check(!get("connect-host-invite-access") && useConnect.getState().view?.invite?.access === "phone", "Phone must be chat only");
  await choose("connect-host-invite-access-type", "desktop");
  const desktop = await until("a Desktop code", () => code() && code() !== first && code());
  await choose("connect-host-invite-access", "edit");
  await until("a new code for the other access", () => code() && code() !== desktop);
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
  const pair = get("connect-host-pair")!.getBoundingClientRect();
  const pilots = get("connect-host-pilots-title")!;
  check(row.role === "pilot" && pilots.textContent === "Paired Pilots", "The Host must list its paired Pilots");
  const heading = pilots.getBoundingClientRect();
  check(heading.right <= pair.left && heading.top < pair.bottom && pair.bottom <= get(id)!.getBoundingClientRect().top,
    "The pairing action should sit beside the heading above the paired Pilots");
  layout(host, "connect-name");
  await until("the remote work", () => shared.worked, 60000);
  const access = get(id + "-access")!;
  access.focus();
  key("End", access);
  await until("Full control highlighted", () => access.getAttribute("aria-activedescendant") === access.id + "-full");
  check(get(access.id + "-edit")?.getAttribute("aria-selected") === "true", "Highlighting an option changed access");
  key("Enter", access);
  await until("the Host terminal and task", () => shared.ran, 45000);
  await choose(id + "-access", "chat");
  await until("the lower access", () => useConnect.getState().view?.devices[0].access === "chat");
  share({ lowered: true });
  await until("the read-only view", () => shared.readOnly);
  await choose(id + "-access-type", "phone");
  await until("phone permissions", () => !get(id + "-access") && get(id + "-scope"));
  layout(host, "connect-name");
  await press(id + "-forget");
  await press(id + "-confirm-confirm");
  await until("the removed device", () => !get(id));
  share({ removed: true });
  await until("the end of the other window", () => shared.done);
  await press("connect-host-toggle");
  await until("the end of remote access", () => useConnect.getState().view?.status === "off");
}

async function projectMenu(row: HTMLElement, merged = false, filesLabel = "Show files") {
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: innerWidth - 10, clientY: innerHeight - 10 }));
  const menu = await until("Host project context menu", () => document.querySelector<HTMLElement>('[role=menu][id^="project-menu-"]'));
  const group = menu.querySelector<HTMLElement>('[role=group][id^="project-menu-host-"]');
  check(group?.getAttribute("aria-label")?.includes("Office workstation"), "Missing Host computer label");
  check(!!menu.querySelector('[id^="project-menu-remove-"]') === merged, "Local project commands on the wrong computer");
  const actions = [...group!.querySelectorAll<HTMLButtonElement>('[role=menuitem]')];
  check(actions.map(item => item.textContent).join("|") === `Open project|New agent chat|${filesLabel}|Refresh`, "Unexpected Host project actions");
  const bounds = menu.getBoundingClientRect();
  check(bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight, "Project menu clipped");
  const [open, create, files, refresh] = actions;
  return { open, create, files, refresh, async dismiss() {
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await until("focus back on the Host project", () => !menu.isConnected && document.activeElement === row);
  } };
}

async function checkLocalProjectExplorer(host: HTMLElement, projectPath: string) {
  const original = useProjects.getState().projects;
  const local = { id: "fixture-local-project", name: "Pilot", path: projectPath, paths: [], localPath: true, pinned: false, lastOpenedAt: 0 };
  const other = { ...local, id: "fixture-other-project", name: "Workspace with a long project name", path: projectPath + "/other" };
  useProjects.setState({ projects: [local, other] });
  const pane = host.appendChild(document.createElement("aside"));
  pane.className = "flex min-h-0 flex-1 flex-col";
  const root = createRoot(pane);
  root.render(<ProjectsPanel sidebar visible onAddProject={() => {}}/>);
  const row = await until("the local project row", () => pane.querySelector<HTMLElement>('[data-project-id="fixture-local-project"]'));
  const selectExplorer = async (label: string) => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: innerWidth - 10, clientY: innerHeight - 10 }));
    const menu = await until("the local project menu", () => document.querySelector<HTMLElement>('[role=menu][id^="project-menu-"]'));
    const explorer = menu.querySelector<HTMLButtonElement>('[role=menuitem][id^="project-menu-explorer-"]');
    const native = menu.querySelector<HTMLButtonElement>('[role=menuitem][id^="project-menu-open-folder-"]');
    check(explorer?.textContent === label && native?.textContent === "Open Native File Explorer", "Missing or mislabeled Explorer actions");
    const bounds = menu.getBoundingClientRect();
    check(bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight, "Local project menu clipped");
    await press(explorer.id);
    await until("the local project menu closes", () => !menu.isConnected);
  };
  const activeProject = useEditor.getState().project;
  const rows = () => [...pane.querySelectorAll<HTMLElement>("[data-project-id]")];
  await press("projects-tree-settings");
  await press("projects-tree-settings-sort");
  await press("projects-tree-settings-sort-manual");
  await press("projects-tree-settings");
  await until("manual project sorting", () => row.hasAttribute("aria-keyshortcuts") && rows().length === 2);
  for (const theme of ["light", "dark"] as const) {
    applyAppearance("zinc", theme);
    for (const width of [196, 420]) {
      pane.style.width = width + "px";
      await checkManualMoves(rows, "project");
      check(readProjectsTreeView().manualProjectOrder.join() === [local.id, other.id].join(), "Project order not saved");
      check(rows().every(item => item.scrollWidth <= item.clientWidth + 1), "Project row clipped at " + width + " in " + theme);
      await selectExplorer("Open Explorer");
      check(useLayout.getState().projectsExplorerProjectId === local.id && useEditor.getState().project === activeProject,
        "Opening Explorer did not target the local project without switching the editor");
      await selectExplorer("Close Explorer");
      check(useLayout.getState().projectsExplorerProjectId === null, "Close Explorer did not clear the target");
    }
  }
  writeProjectsTreeView({ projectSort: "alphabetical", manualProjectOrder: [] });
  root.unmount();
  pane.remove();
  useProjects.setState({ projects: original });
}

async function checkChatOrdering(pane: HTMLElement, chat: string, other: string) {
  await press("projects-tree-settings");
  await press("projects-tree-settings-agents");
  check(get("projects-tree-settings-agents-provider")?.textContent === "By Harness", "Missing harness layout");
  await press("projects-tree-settings-agents-computer");
  await press("projects-tree-settings-chat-sort");
  await press("projects-tree-settings-chat-sort-manual");
  await press("projects-tree-settings");
  const section = await until("computer section inside the project", () => get(chat)?.closest('[id^="project-chat-computer-group-"][role="none"]'));
  const toggle = section.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  check(toggle.title.includes("Office workstation") && section.contains(get(other)), "Host chats grouped under the wrong computer");
  check(!get(chat)?.querySelector('[id^="project-chat-computer-name-"]'), "Computer repeated on every chat");
  for (const mode of ["light", "dark"] as const) {
    applyAppearance("zinc", mode);
    for (const width of [196, 420]) {
      pane.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      check(toggle.scrollWidth <= toggle.clientWidth + 1 && toggle.getBoundingClientRect().right <= pane.getBoundingClientRect().right + 1,
        "Chat section clipped at " + width + " in " + mode);
    }
  }
  pane.style.width = "";
  await press(toggle.id);
  await until("collapsed chat section", () => !get(chat) && !get(other));
  toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  const rows = () => [...section.querySelectorAll<HTMLElement>("[data-chat-order]")];
  await until("reopened manual chat list", () => rows().length >= 2);
  await checkManualMoves(rows, "chat");
  check(get("daemon-agent-input")?.textContent === "unsubmitted draft", "Reordering switched the active chat");
  writeProjectsTreeView({ chatSort: "tab", agents: "flat" });
  await until("restored flat tab order", () => get(chat)?.querySelector('[id^="project-chat-computer-name-"]'));
}

async function checkManualMoves(rows: () => HTMLElement[], kind: string) {
  const [first, second] = rows();
  first.focus();
  first.scrollIntoView({ block: "nearest", inline: "nearest" });
  first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }));
  await until(kind + " moved by keyboard", () => rows()[0] === second && rows()[1] === first);
  check(document.activeElement === first, "Reordering lost keyboard focus");
  const pointer = (type: string, row: HTMLElement) => {
    const rect = row.getBoundingClientRect();
    first.dispatchEvent(new PointerEvent(type, { clientX: rect.left + rect.width / 2, clientY: rect.top + 3,
      pointerId: 42, pointerType: "mouse", bubbles: true, cancelable: true }));
  };
  pointer("pointerdown", first);
  pointer("pointermove", second);
  pointer("pointerup", second);
  await until(kind + " moved by pointer", () => rows()[0] === first && rows()[1] === second);
}

async function checkComputerViews(computer: string, chat: string, backgroundChat: string, projectPath: string) {
  const original = useProjects.getState().projects;
  const local = { id: "fixture-local-project", name: "Pilot", path: projectPath, paths: [], localPath: true, pinned: false, lastOpenedAt: 0 };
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
      const actions = await projectMenu(caption.closest<HTMLElement>('[data-project-id]')!);
      check(document.activeElement === actions.open, "The Host project menu did not focus Open project");
      actions.open.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      check(document.activeElement === actions.create, "ArrowDown did not reach New agent chat");
      await actions.dismiss();
    }
  }
  pane.style.width = "";
  await mode("grouped");
  const prefix = "projects-computer-" + computer;
  const toggle = await until("Host group", () => get(prefix + "-toggle"));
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
  await until("only the Host collapsed", () => localRow() && !get(chat) && toggle.getAttribute("aria-expanded") === "false");
  toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  await until("reopened Host group", () => get(chat));
  await press("projects-collapse-all");
  await until("both groups collapsed", () => !get(chat) && !localRow() && toggle.getAttribute("aria-expanded") === "false");
  await press("projects-expand-all");
  await until("both groups expanded", () => get(chat) && localRow());
  await press("projects-return-local");
  await until("background Host projects", () => !get("projects-host-view") && get(chat) && localRow());
  const hostRow = () => pane.querySelector<HTMLElement>('[data-project-id^="host/"]')!;
  const previous = useComputers.getState()[computer].catalog;
  await press((await projectMenu(hostRow())).refresh.id);
  await until("the background Host refreshed", () => useComputers.getState()[computer].catalog !== previous);
  check(!get("projects-host-view"), "Refresh switched computers");
  await press((await projectMenu(hostRow())).open.id);
  await until("the Host project opened from its menu", () => get("projects-host-view") && hostRow()?.getAttribute("aria-current") === "true");
  await press("projects-return-local");
  await until("local editor after opening the Host project", () => !get("projects-host-view") && get(chat));
  await press(chat);
  await until("the draft reopened from the other computer", () => get("daemon-agent-input")?.textContent === "unsubmitted draft");
  check(useConnect.getState().remote === computer, "The chat opened on the wrong computer");
  await mode("selector");
  await until("the restored selector", () => get("projects-host") && !localRow() && get(chat));
  await press("projects-host");
  const list = await until("All Computers option at top of Desktops list", () => get("projects-host-list"));
  const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
  check(options[0]?.id === "projects-all" && options[0].textContent?.includes("All Computers"), "All Computers must be at the top of the list");
  check(options[1]?.id === "projects-local", "This computer must follow All Computers");
  await press("projects-all");
  await until("All Computers view active", () => readProjectsTreeView().allComputers && get("projects-host-label")?.textContent === "All Computers" && localRow() && get(chat));
  await press("projects-worktree");
  const localChoice = await until("the Pilot checkout", () => usable("projects-worktree-local-0"));
  const primary = await until("the Host checkout", () => useComputers.getState()[computer]?.worktrees?.find(row => !row.managed));
  const hostChoice = await until("the Host project in All Computers", () => usable(`projects-worktree-${computer}-${primary.id}`));
  check(localChoice.textContent?.includes("Pilot") && hostChoice.textContent?.includes("Office workstation"), "Worktrees lost their project or computer labels");
  await fill("projects-worktree-search", "Pilot");
  await until("filtered to the local checkout", () => !get(hostChoice.id));
  get("projects-worktree-search")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await until("a local diff in the correct checkout", () => get("local-worktree-diff")?.textContent?.includes("Only in the Pilot checkout"));
  check(useConnect.getState().remote === computer, "A local review changed the current computer");
  await press("local-worktree-close");
  await until("focus restored after local review", () => !get("local-worktree-review") && document.activeElement === get("projects-worktree"));
  await press("projects-worktree");
  await press(hostChoice.id);
  await until("review the Host project folder instead of the selected chat checkout", () => get("host-review-target")?.textContent?.includes("main") && get("host-diff-empty"));
  await press("daemon-changes-tab");
  await until("review kept the chat and draft", () => get("daemon-agent-input")?.textContent === "unsubmitted draft");
  const chatComputer = await until("computer name under chat title", () => get(chat)?.querySelector<HTMLElement>('[id^="project-chat-computer-name-"]'));
  check(chatComputer.textContent?.includes("Office workstation") && chatComputer.parentElement?.querySelector("svg"), "Missing computer name or icon under chat title");
  for (const theme of ["light", "dark"] as const) {
    applyAppearance("zinc", theme);
    for (const width of [196, 420]) {
      pane.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      const bounds = chatComputer.getBoundingClientRect();
      const rowBounds = get(chat)!.getBoundingClientRect();
      check(bounds.width > 0 && bounds.right <= pane.getBoundingClientRect().right && bounds.top >= rowBounds.top && bounds.bottom <= rowBounds.bottom + 1,
        "Chat computer name clipped in All Computers at " + width + " in " + theme);
    }
  }
  pane.style.width = "";
  await checkChatOrdering(pane, chat, backgroundChat);
  await press("projects-return-local");
  await until("local editor with All Computers kept", () => !get("projects-host-view") && get("projects-host-label")?.textContent === "All Computers" && localRow() && get(chat));
  const background = await until("the other Host chat", () => get(backgroundChat));
  background.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const archive = await until("Archive chat in the Host menu", () => document.querySelector<HTMLElement>('[role=menuitem][id^="project-chat-menu-close-"]'));
  check(archive.textContent === "Archive chat" && document.activeElement === archive, "Host archive must be keyboard accessible");
  archive.click();
  await until("the background chat archived", () => !get(backgroundChat) && get(chat));
  check(!get("projects-host-view") && localRow(), "Archiving a background chat switched computers");
  await press(chat);
  await until("remote draft reopened from All Computers", () => get("daemon-agent-input")?.textContent === "unsubmitted draft" && get("projects-host-label")?.textContent === "All Computers");
  await (await projectMenu(hostRow())).dismiss();
  useProjects.setState({ projects: [{ ...local, name: "Host" }] });
  const merged = await until("one merged row for both computers", () => !hostRow() ? localRow() : null);
  const sharedMenu = await projectMenu(merged, true);
  check(get("projects-host-view") && document.querySelector('[id^="project-menu-local-"]')?.textContent === "This computer", "Opening a merged menu changed computers or hid the local actions");
  await sharedMenu.dismiss();
  check(useConnect.getState().remote === computer, "Dismissing a merged menu switched computers");
  useProjects.setState({ projects: [local] });
  await until("separate projects again", hostRow);
  await press("projects-host");
  await press("projects-remote-" + computer);
  await until("exited All Computers back to single computer", () => !readProjectsTreeView().allComputers && get("projects-host") && !localRow() && get(chat));
  useProjects.setState({ projects: original });
}

// Exercise exhausted and paid rows without asking a real account to run out of usage.
function fixtureLimits(agent: string, id: string, paidOverage = false) {
  const measuredAt = Date.now();
  return pickerLimits(agent, { loading: false, data: {
    status: "ok", source: "fixture", measuredAt, paidOverage, plan: null, credits: null, todayTokens: null, recentTokens: null,
    windows: [{ id, label: "Weekly limit", usedPercent: 100, used: null, limit: null, unlimited: false,
      unit: null, windowMinutes: 10080, resetsAt: measuredAt + 3600000 }],
  } }, [])!;
}

async function checkPickerQuota() {
  const pane = document.body.appendChild(document.createElement("div"));
  pane.className = "fixed top-0 left-0 z-50 bg-zinc-900";
  const root = createRoot(pane);
  const quotas = new Map([["codex", fixtureLimits("codex", "codex-secondary")],
    ["claude", fixtureLimits("claude", "seven_day_opus")], ["grok-build", fixtureLimits("grok-build", "plan", true)]]);
  const sid = (name: string) => "quota-" + name;
  const models = ["claude-opus-4", "claude-sonnet-4"].map(id => ({ id, name: id, inputPerMillion: NaN, outputPerMillion: NaN }));
  const noop = () => {};
  let picked = "";
  root.render(<QuotaContext.Provider value={quotas}><ComposerToolbarRow sid={sid}>
    <AgentSelectors sid={sid} agent="claude" model={models[0].id} catalog={models} modelsLoading={false} modelTitle="Models"
      providerPicker={<HostProviderPicker agent="claude" providers={[...quotas.keys()]} disabled={false} onChange={id => { picked = id; }}/>}
      setModel={id => { picked = id; }} thinkingOverride={null} thinkingValue={null} setThinking={noop} workMode="agent" setWorkMode={noop} closeMenu={noop}/>
  </ComposerToolbarRow></QuotaContext.Provider>);
  await until("selected model limit", () => get("quota-agent-quota-note"));
  layout(pane, "quota-agent-model");
  await press("daemon-agent-picker");
  const item = (agent: string) => domId("daemon-agent-picker-item", agent);
  const paid = await until("paid provider", () => usable(item("grok-build")));
  check(paid.textContent?.includes("Using Paid Overage") && get(item("codex"))?.matches(":disabled") && usable(item("claude")), "Wrong provider availability");
  await press(paid.id);
  await until("paid provider selected", () => picked === "grok-build");
  await press("quota-agent-model");
  const search = await until("model search", () => usable("quota-agent-model-search"));
  const blocked = get("quota-agent-model-option-0")!;
  check(blocked.matches(":disabled") && blocked.textContent?.includes("Weekly limit"), "Missing disabled model");
  blocked.click();
  check(picked === "grok-build", "Selected a disabled model");
  await fill(search.id, "claude");
  await until("keyboard skips exhausted model", () => search.getAttribute("aria-activedescendant") === "quota-agent-model-option-1");
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await until("enabled model chosen", () => picked === models[1].id && document.activeElement === get("quota-agent-model"));
  root.unmount();
  pane.remove();
}

async function checkChatComputer(computer: string) {
  const shared = useComputers.getState()[computer].catalog!.workspaces![0];
  get("projects-host-view")!.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, key: "ArrowLeft", bubbles: true, cancelable: true }));
  await until("the Pilot editor", () => !get("projects-host-view"));
  const project = "C:/Pilot", agent = "local-only", name = "fixture-new", key = sessionKey(agent, name);
  const original = useProjects.getState().projects;
  const agents = useAgents.getState();
  const catalog = useAgentCatalog.getState();
  const local = { id: "unrelated", name: "Pilot", path: project, paths: [], localPath: true, pinned: false, lastOpenedAt: 0 };
  useProjects.setState({ projects: [local] });
  useAgentCatalog.setState({ loadedOnce: true, lastOnline: true });
  useAgents.setState({ project, states: { [key]: { key, agent, name, recordId: "empty-local-chat", items: [], historyLoaded: true,
    running: null, model: "", thinking: null, workMode: "agent", changed: {}, error: null, mode: null, fast: null, queue: [],
    computerUse: false, allowAllApprovals: false } } });
  const pane = document.body.appendChild(document.createElement("div"));
  pane.className = "fixed top-0 left-0 z-50 bg-zinc-900";
  const root = createRoot(pane);
  const composer = <AgentComposer scope="fixture" project={project} sessionId={key} disabled={false} focusNonce={0}/>;
  root.render(<QuotaContext.Provider value={new Map([[agent, fixtureLimits("claude", "seven_day")]])}>{composer}</QuotaContext.Provider>);
  const id = "fixture-agent-computer", input = "fixture-agent-input", projectId = "fixture-agent-shared-project";
  const trigger = await until("the computer picker", () => usable(id));
  check(trigger.textContent === "This computer" && trigger.getBoundingClientRect().right <= get("fixture-agent-projects-toggle")!.getBoundingClientRect().left,
    "New chats must default to This computer, left of Add project");
  layout(pane, id, [264, 720]);
  let sent = 0;
  useAgents.setState({ send: () => { sent++; } });
  await fill(input, "quota warning");
  await press("fixture-agent-send");
  check(sent === 1 && useToasts.getState().toasts.some(t => t.tone === "warning" && t.message.includes("Weekly limit")),
    "Sending from an exhausted selection should warn but not block");
  useAgents.setState({ send: agents.send });
  root.render(<QuotaContext.Provider value={new Map()}>{composer}</QuotaContext.Provider>);
  await until("cleared quota", () => !get("fixture-agent-quota-note") && !get(input)?.textContent);
  await fill(input, "say From the composer");
  const pressKey = (element: HTMLElement, key: string) => element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  trigger.focus();
  pressKey(trigger, "End");
  await until("the paired choice", () => trigger.getAttribute("aria-activedescendant") === id + "-" + computer);
  pressKey(trigger, "Enter");
  await until("the shared project picker with keyboard focus retained", () => usable(projectId) && document.activeElement === get(id));
  check(!usable("fixture-agent-send") && !get("projects-host-view"), "A nonmatching project must not be guessed or sent locally");
  await choose(projectId, shared.id);
  await until("a sendable remote draft", () => usable("fixture-agent-send"));
  // Both test daemons share a binary. Vary just the release reported by the selected Host.
  async function checkMismatch(scope: string) {
    const link = useComputers.getState()[computer];
    const notice = scope + "-agent-daemon-version-warning";
    check(link.catalog?.daemonVersion && !get(notice), "Matching releases should not warn");
    const client = link.session!.client, call = client.call;
    client.call = async (op, params, operation) => {
      const result = await call(op, params, operation);
      if (op === "list" && result && typeof result === "object") Object.assign(result, { daemonVersion: "0.0.1" });
      return result;
    };
    try {
      link.refresh();
      await until("the simulated older release", () => useComputers.getState()[computer].catalog?.daemonVersion === "0.0.1");
      const warning = await until(notice, () => usable(notice));
      check(warning.textContent?.includes("0.0.1") && warning.textContent.includes(link.catalog.daemonVersion), "Missing release numbers");
      if (scope === "fixture") {
        check(usable("fixture-agent-send"), "The version warning blocked sending");
        layout(pane, notice, [264, 720]);
      }
    } finally {
      client.call = call;
      link.refresh();
    }
    await until("the warning to clear after a matching release", () => !get(notice));
  }
  await checkMismatch("fixture");
  layout(pane, id, [264, 720]);
  await choose(id, "local");
  await until("the restored local draft", () => get(input)?.textContent === "say From the composer" && usable("fixture-agent-projects-toggle"));
  useProjects.setState({ projects: [{ ...local, name: "HOST" }] });
  await choose(id, computer);
  await until("matching project by unique name", () => get(projectId)?.textContent === "Host" && usable("fixture-agent-send"));
  await choose(id, "local");
  useProjects.setState({ projects: [{ ...local, id: shared.project }] });
  await choose(id, computer);
  await until("matching project by ID", () => get(projectId)?.textContent === "Host" && usable("fixture-agent-send"));
  check(!get("projects-host-view") && get(input)?.textContent === "say From the composer", "Choosing a computer switched workspaces or lost text");
  await press("fixture-agent-send");
  const dialog = await until("the paired workspace on Send", () => get("projects-host-view"));
  await until("a reply to the first turn", () => dialog.querySelector('[data-chat-reply]')?.textContent === "From the composer");
  check(dialog.querySelectorAll("[data-chat-user]").length === 1 && !get(input)?.textContent && !useAgents.getState().states[key].items.length,
    "The first message must move to exactly one remote turn");
  await checkMismatch("daemon");
  const destination = get("daemon-agent-computer");
  check(destination?.textContent?.includes("Office workstation") && !destination.matches('[role="combobox"]') && get(id)?.textContent === "This computer",
    "An established chat must stay on its computer and the next draft must default to This computer");
  useAgents.setState(state => ({ states: { [key]: { ...state.states[key], items: [
    { kind: "user", id: "sent", turnId: "history", text: "Local", at: 0, context: [], media: [] },
  ] } } }));
  await until("the original local chat pinned to This computer", () => get(id)?.textContent === "This computer" && !get(id)?.matches('[role="combobox"]'));
  root.unmount();
  pane.remove();
  useAgents.setState(agents);
  useAgentCatalog.setState(catalog);
  useProjects.setState({ projects: original });
  // The first turn finished in view. Finish another turn in the same fixture chat
  // while its tab is closed, then review it from All Computers.
  const closeChat = async () => {
    const close = await until("the composer chat tab", () => dialog.querySelector<HTMLButtonElement>('.editor-tab[aria-selected=true] [id^="editor-tab-close"]'));
    await press(close.id);
    await until("the empty remote editor", () => !get("daemon-agent-panel") && usable("daemon-new"));
  };
  const row = await until("the composer chat in Projects", () => document.querySelector<HTMLElement>('#projects-list [id^="project-chat-"][role=treeitem][aria-selected=true]'));
  const status = () => get(row.id)?.querySelector<HTMLElement>('[id^="project-chat-status-"][role=img]');
  await until("the visible remote completion", () => status()?.getAttribute("aria-label") === "Done");
  await closeChat();
  await press("projects-host");
  await press("projects-all");
  await until("All Computers with the reviewed chat", () => get("projects-host-label")?.textContent === "All Computers" && status()?.getAttribute("aria-label") === "Done");
  const link = useComputers.getState()[computer];
  check(link.catalog?.chats.length === 1, "Expected just the fixture chat");
  await link.session!.client.call("send", { chat: link.catalog.chats[0].id, turn: crypto.randomUUID(), text: "say Background reply" });
  await until("the unopened remote reply", () => status()?.getAttribute("aria-label")?.includes("The agent finished this chat"));
  const projects = get("fixture-projects")!;
  for (const theme of ["light", "dark"] as const) {
    applyAppearance("zinc", theme);
    for (const width of [196, 420]) {
      projects.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      const bounds = status()!.getBoundingClientRect();
      check(bounds.width > 0 && bounds.right <= projects.getBoundingClientRect().right + 1, `Remote status clipped at ${width} in ${theme}`);
    }
  }
  projects.style.width = "";
  get(row.id)!.focus();
  get(row.id)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await until("the reviewed remote reply", () => status()?.getAttribute("aria-label") === "Done" && dialog.textContent?.includes("Background reply"));
  await closeChat();
  await press("projects-host");
  await press("projects-remote-" + computer);
  await until("the reviewed chat in the single computer tree", () => !readProjectsTreeView().allComputers && status()?.getAttribute("aria-label") === "Done");
  return dialog;
}

async function checkPilot(host: HTMLElement, args: Args) {
  await checkPickerQuota();
  const menu = document.createElement("div");
  menu.id = "fixture-settings";
  const settings = createRoot(menu);
  settings.render(<ProjectsTreeSettings anchor={{ x: 0, y: 0 }} view={readProjectsTreeView()} singleOpen={false}
    onClose={() => {}} onView={() => {}} onSingleOpen={() => {}} />);
  const choice = await until("computer settings", () => get("projects-tree-settings-computer"));
  check(choice.matches(":disabled"), "Computer view needs a relay");
  await setup(host, "Laptop", args.relay);
  check(get("connect-pilot-title")?.textContent === "Pilot · Connect to a Host", "The Pilot connects to a Host");
  check(choice.matches(":disabled"), "Computer view needs a paired Host");
  settings.unmount();
  await fill("connect-pilot-code", "123");
  await press("connect-pilot-join");
  await until("what is wrong with the code", () => get("connect-pilot-error")?.textContent?.includes("9-digit"));
  await fill("connect-pilot-code", await until("the code", () => shared.code as string));
  await press("connect-pilot-join");
  share({ match: await until("the match", () => get("connect-pilot-match")?.textContent) });
  layout(host, "connect-name");

  await until("the local confirmation", () => usable("connect-pilot-confirm"));
  // The primary button keeps its foreground in both themes. Sample the matching code.
  layout(host, "connect-pilot-match");
  await press("connect-pilot-confirm");

  // Pairing leads straight to the other computer.
  let dialog = await until("the remote workspace", () => document.querySelector<HTMLElement>("#projects-host-view"));
  await until("its projects", () => usable("daemon-new"));
  layout(dialog, "daemon-new", [264, 720, 1080]);
  dialog.style.width = "720px";
  await press("daemon-new-agent-picker");
  await until("provider choices before creating", () => get("daemon-new-agent-picker-menu")?.textContent?.toLowerCase().includes("fake"));
  await press("daemon-new-agent-picker");
  const quotaHost = useComputers.getState()[useConnect.getState().remote];
  check(quotaHost.catalog?.pickerQuota, "Host did not advertise picker quota support");
  const quota = await quotaHost.session!.client.call("pickerQuota", { provider: "fake" });
  check(quota.exhausted.length === 0 && !quota.paidOverage && !("credits" in quota), "Unexpected Host quota response");
  dialog = await checkChatComputer(useConnect.getState().remote);
  dialog.style.width = "720px";
  await press("daemon-new");
  await until("a new chat", () => usable("daemon-agent-picker") && get("daemon-agent-transcript"));
  const tree = get("projects-list")!;
  const selectedChat = () => get("projects-list")?.querySelector<HTMLElement>('[id^="project-chat-"][role=treeitem][aria-selected=true]');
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
  // The daemon starts without a model cache. Opening the chat must discover
  // its choices, even if the user never presses Refresh models.
  await press("daemon-agent-model");
  const fast = await until("the Host's models without a manual refresh", () => usable("daemon-agent-model-option-1"));
  check(fast.textContent?.includes("Fast fixture"), "Missing the Host's model name");
  await press("daemon-agent-model");
  await press("daemon-agent-thinking");
  check(usable("daemon-agent-thinking-high") && get("daemon-agent-thinking-low")?.matches(":disabled"),
    "Thinking options must match the Host's default model");
  await press("daemon-agent-thinking-default");
  await press("daemon-agent-model");
  await press(fast.id);
  await until("a model without thinking levels", () => get("daemon-agent-thinking")?.matches(":disabled"));
  await press("daemon-agent-model");
  await press("daemon-agent-model-option-0");
  await press("daemon-agent-thinking");
  check((await until("unavailable thinking option", () => get("daemon-agent-thinking-low"))).matches(":disabled"),
    "The Pilot offered a thinking level the Host cannot use");
  await press("daemon-agent-thinking-high");
  await press("daemon-model-refresh");
  await until("manual model refresh", () => usable("daemon-model-refresh"));
  check(get("daemon-agent-model")?.textContent?.includes("fixture") &&
    get("daemon-agent-thinking-label")?.textContent === "High", "Refresh lost the selected model or thinking level");
  await press("daemon-agent-work-mode");
  await press("daemon-agent-work-mode-ask");
  await until("Ask mode", () => get("daemon-agent-work-mode-label")?.textContent === "Ask");
  await checkRemoteMentions();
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
  const second = selectedChat()!.id;
  shortcut("w");
  await until("return to the first tab", () => editorTabs().length === 1 && get("daemon-agent-input")?.textContent === "unsubmitted draft");
  check(get(second), "Closing a tab must not archive the chat");
  const hostProject = () => get("projects-list")!.querySelector<HTMLElement>('[data-project-id^="host/"]')!;
  await press((await projectMenu(hostProject())).create.id);
  // Wait for the new composer to finish mounting and taking focus before testing keyboard focus in Projects.
  const third = await until("another selected Host chat", () => editorTabs().length === 2 && usable("daemon-agent-picker") &&
    document.activeElement === get("daemon-agent-input") && selectedChat()?.id !== selectedRow.id ? selectedChat() : null);
  const archive = third.querySelector<HTMLButtonElement>('button[aria-label="Archive chat"]');
  check(archive, "The Host chat is missing its Projects archive action");
  archive.focus({ focusVisible: true } as FocusOptions);
  const pane = get("fixture-projects")!;
  for (const theme of ["light", "dark"] as const) {
    applyAppearance("zinc", theme);
    for (const width of [196, 420]) {
      pane.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      const rect = archive.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      check(document.activeElement === archive && rect.width > 0 && rect.right <= pane.getBoundingClientRect().right + 1 && archive.contains(hit),
        `Focused archive button clipped at ${width} in ${theme}: focus=${document.activeElement?.id}, hit=${hit?.id}, right=${rect.right}, top=${rect.top}, paneRight=${pane.getBoundingClientRect().right}, focusWithin=${archive.parentElement?.matches(":focus-within")}`);
    }
  }
  pane.style.width = "";
  await press(archive.id);
  await until("archive closes only its tab", () => !get(third.id) && editorTabs().length === 1 && get("daemon-agent-input")?.textContent === "unsubmitted draft");
  const computer = useConnect.getState().remote;
  const previous = useComputers.getState()[computer].catalog;
  await press("daemon-refresh");
  await until("the refreshed Host tree", () => useComputers.getState()[computer].catalog !== previous && get(second) && get(selectedRow.id) && !get(third.id));
  await press(get(selectedRow.id)!.querySelector<HTMLButtonElement>('button[aria-label="Archive chat"]')!.id);
  await until("archive protects unsent drafts", () => usePrompts.getState().notice?.includes("unsent message") && get("daemon-agent-input")?.textContent === "unsubmitted draft");
  usePrompts.getState().setNotice(null);
  await checkComputerViews(computer, selectedRow.id, second, args.project);
  dialog = get("projects-host-view")!;
  const selector = get("projects-host")!;
  const key = (key: string) => selector.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  check(selector.getAttribute("role") === "combobox" && get("projects-host-count")?.textContent === "2", "Include this computer and the Host");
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
      const worktree = get("projects-worktree")!;
      check(worktree.getBoundingClientRect().left >= selector.getBoundingClientRect().right && worktree.getBoundingClientRect().right <= projects.getBoundingClientRect().right + 1,
        "Worktree selector clipped at " + width + " in " + theme);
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
  await until("the All Computers option", () => selector.getAttribute("aria-activedescendant") === "projects-all");
  key("ArrowDown");
  await until("the local option", () => selector.getAttribute("aria-activedescendant") === "projects-local");
  key("Enter");
  await until("the local workbench", () => !get("projects-host-view"));
  check(!!get("projects-header") && !!get("projects-list") && !get(selectedRow.id), "The local tree kept the Host's chats");
  await press("connect-pilot-" + computer + "-open");
  dialog = await until("the reopened computer", () => get("projects-host-view"));
  dialog.style.width = "720px";
  await until("the restored draft", () => get("daemon-agent-input")?.textContent === "unsubmitted draft" && usable("daemon-agent-send"));
  check(get("daemon-agent-work-mode-label")?.textContent === "Ask" &&
    get("daemon-agent-thinking-label")?.textContent === "High" &&
    get("daemon-agent-model")?.textContent?.includes("fixture"), "Lost the chat controls on return");
  get("daemon-agent-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
  await until("keyboard mode cycling", () => get("daemon-agent-work-mode-label")?.textContent !== "Ask");
  await press("daemon-agent-work-mode");
  await press("daemon-agent-work-mode-agent");
  await fill("daemon-agent-input", "say Connected\nask edit ran.txt\nquestion Continue?\nactivity\nsay Finished");
  check(document.activeElement === get("daemon-agent-input"), "The message field should have focus");
  await press("daemon-agent-send");
  await until("the approval", () => usable("daemon-decision-0-once"));
  await until("one waiting approval", () => attention() === "1");
  await until("archive unavailable during a turn", () => selectedChat() && !selectedChat()!.querySelector('button[aria-label="Archive chat"]'));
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
  const toggle = await until("the finished run with collapsed actions", () => {
    const toggle = dialog.querySelector<HTMLButtonElement>('[id^="daemon-agent-run-"][id$="-toggle"]');
    return toggle && transcript().includes("Run summary") && dialog.querySelector('[data-chat-reply]')?.textContent === "Finished" ? toggle : null;
  });
  check(toggle.textContent?.includes("Show actions (3)") && toggle.getAttribute("aria-expanded") === "false",
    "Earlier public updates should be collapsed under the final reply");
  layout(dialog, toggle.id, [320, 720, 1080]);
  toggle.focus();
  check(document.activeElement === toggle, "Run actions should be keyboard focusable");
  await press(toggle.id);
  await until("the earlier public update", () => Array.from(dialog.querySelectorAll('[data-chat-reply]')).some(row => row.textContent?.includes("Connected")));
  check(!transcript().includes("Fixture-only thought") && !transcript().includes("fixture-private.txt"), "Private action details crossed the connection");
  await press(toggle.id);
  check(toggle.getAttribute("aria-expanded") === "false", "The actions should collapse again");

  await until("the request count to clear", () => attention() === "0");
  await until("the question icon replaced by Done", () => get(selectedRow.id)?.querySelector('[id^="project-chat-status-"][aria-label="Done"] svg'));
  dialog.style.width = "1080px";
  check(get("daemon-files-tab")?.getAttribute("aria-pressed") === "false", "Files should not replace or split the chat by default");
  const mark = await until("the chat's worktree in Projects", () => get(selectedRow.id)?.querySelector<HTMLElement>('[id^="project-chat-worktree-"][role=img]'));
  check(/Worktree: .+, Branch: .+/.test(mark.getAttribute("aria-label") ?? "") && mark.style.color, "The worktree needs its name, branch and color");

  const agents = useSettings.getState().agents;
  useSettings.setState({ agents: { ...agents, presets: [
    { name: "Careful", provider: "fake", model: "fixture", thinking: "high", mode: "ask" },
    { name: "Elsewhere", provider: "codex", model: "", thinking: null }] } });
  await press("daemon-agent-preset-picker");
  const preset = (name: string) => Array.from(document.querySelectorAll<HTMLElement>("#daemon-agent-preset-menu [role^=menuitem]"))
    .find(item => item.textContent?.includes(name));
  await until("presets that fit the Host", () => preset("Careful") && preset("Elsewhere")?.matches(":disabled, [aria-disabled=true]"));
  preset("Careful")!.click();
  await until("the preset applied", () => get("daemon-agent-work-mode-label")?.textContent === "Ask");
  await press("daemon-agent-work-mode");
  await press("daemon-agent-work-mode-agent");
  useSettings.setState({ agents });

  const pixel = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), char => char.charCodeAt(0));
  const transferred = new DataTransfer();
  transferred.items.add(new File([pixel], "pixel.png", { type: "image/png" }));
  get("daemon-agent-input")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transferred, bubbles: true, cancelable: true }));
  const picture = await until("the uploaded image in the shared composer attachment row", () => {
    const row = dialog.querySelector<HTMLElement>("#daemon-agent-context [data-attachment-id]");
    return row && !row.querySelector('[id^="daemon-agent-media-uploading-"]') ? row : null;
  });
  check(picture.textContent?.trim() === "pixel.png" && !!picture.querySelector('img[src^="blob:"]'), "The image failed: " + picture.title);
  check(get("daemon-agent-context")!.compareDocumentPosition(get("daemon-agent-input")!) & Node.DOCUMENT_POSITION_FOLLOWING,
    "The attachment must appear above the message field, as it does in local chats");
  const preview = picture.querySelector<HTMLButtonElement>('[aria-label="Preview pixel.png"]')!;
  const attachments = get("daemon-agent-context")!;
  layout(attachments, preview.id, [220, 360]);
  attachments.style.width = "";
  await press(preview.id);
  await until("the decoded remote image preview", () => {
    const image = get(preview.id + "-image") as HTMLImageElement | null;
    return image?.naturalWidth && get(preview.id + "-dialog")?.hasAttribute("open");
  });
  await press(preview.id + "-dialog-close");
  await until("the preview dismisses", () => !get(preview.id + "-dialog"));
  await press(picture.querySelector<HTMLButtonElement>('[aria-label="Remove pixel.png"]')!.id);
  await until("the attachment is removed and focus returns to the composer", () =>
    !get("daemon-agent-context") && document.activeElement === get("daemon-agent-input"));

  useLayout.setState(state => ({ left: { ...state.left, open: true, active: "projects" } }));
  await press((await projectMenu(hostProject())).files.id);
  const dock = await until("the remote file pane beside Projects", () => get("fixture-project-files"));
  check(useLayout.getState().left.active === "projects" && selectedChat(), "Showing remote files replaced Projects or closed the chat");
  check(dock.getBoundingClientRect().left >= get("fixture-projects")!.getBoundingClientRect().right - 1, "Files are not to the right of Projects");
  const dockFile = await until("the remote README in the project file pane", () =>
    [...dock.querySelectorAll<HTMLElement>('[id^="project-files-explorer-row-"]')].find(row => row.textContent?.trim() === "README.md"));
  layout(dock, "project-files-explorer-close", [220, 360]);
  await (await projectMenu(hostProject(), false, "Hide files")).dismiss();
  dockFile.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true }));
  await until("the remote file selected", () => dockFile.getAttribute("aria-selected") === "true");
  get("project-files-explorer-tree")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await until("Enter opens a remote editor tab", () => [...editorTabs()].some(tab => tab.textContent?.includes("README.md") && tab.getAttribute("aria-selected") === "true"));
  await press("project-files-explorer-close");
  await until("the file pane closes without closing the editor tab", () => !get("fixture-project-files") && [...editorTabs()].some(tab => tab.textContent?.includes("README.md")));
  await press("daemon-explorer-tab");
  const explorer = await until("the standalone Explorer toolbar still works", () => get("fixture-explorer"));
  // Switching computers remounts Explorer. Never click a row from the previous workspace.
  const fileRow = (name: string) => [...document.querySelectorAll<HTMLElement>('#fixture-explorer [id^="explorer-row-"]')]
    .find(row => row.querySelector('[id^="explorer-name-"]')?.textContent?.trim() === name);
  const file = await until("the Host's files in the built-in Explorer", () => fileRow("README.md"));
  check(usable("explorer-upload") && usable("explorer-new-file"), "The Explorer cannot add files in the chat's worktree");
  layout(explorer, "explorer-upload", [220, 360]);
  explorer.style.width = "";
  await press("explorer-new-file");
  await fill("explorer-draft-input", "made.txt");
  get("explorer-draft-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await until("the new file on the Host", () => fileRow("made.txt"));
  const { files } = useHostFiles.getState().current!;
  check(await files.upload("incoming", [{ source: args.transfer!.upload, name: "payload", replace: false }]), "Upload: " + get("explorer-transfer")?.textContent);
  await until("the uploaded folder", () => fileRow("incoming"));
  check(/1 protected item/.test((await until("the result of the upload", () => get("explorer-transfer")))?.textContent ?? ""), "The skipped secret was not mentioned");
  layout(explorer, "explorer-upload", [220, 360]);
  explorer.style.width = "";
  check(await files.download([{ path: "incoming/payload", folder: true }], args.transfer!.download), "Download: " + get("explorer-transfer")?.textContent);
  file.click();
  await until("the file as an editor tab", () => Array.from(editorTabs()).some(tab =>
    tab.textContent?.includes("README.md") && tab.getAttribute("aria-selected") === "true"));
  const model = () => monaco.editor.getModels().find(model => model.uri.scheme === "ce-ade-remote" && model.uri.toString().includes("README.md"));
  await until("the file", () => model()?.getValue().includes("Pair workspace"));
  layout(dialog, "daemon-new", [1080]);
  const chat = get("daemon-selected")!.getBoundingClientRect(), editor = Array.from(dialog.querySelectorAll<HTMLElement>('[id*="-editor-"]')).find(item => /-editor-\d+$/.test(item.id) && item.getClientRects().length)!.getBoundingClientRect();
  check(editor.width > 300 && chat.left >= editor.right, "The file covers the chat");
  model()!.setValue("Edited from the Pilot\n");
  const save = () => dialog.querySelector<HTMLButtonElement>('[id$="-save"]:enabled');
  (await until("a file to save", save)).click();
  await until("the saved file", () => dialog.textContent?.includes("README.md · Saved"));

  await press("projects-host");
  await until("the red Git icon for the Host", () => usable("projects-remote-" + computer + "-git") && usable("projects-host-git"));
  check(!get("projects-local-git"), "The Host's changes marked this computer");
  await press("projects-host");
  await press("projects-worktree");
  const changed = await until("a changed Host checkout", () => useComputers.getState()[computer]?.worktrees?.find(row => row.managed && row.dirty));
  check(!get("projects-worktree-local-0"), "The remote picker included a Pilot checkout");
  await press(`projects-worktree-${computer}-${changed.id}`);
  await until("the first diff without a review click", () => get("host-diff")?.textContent?.includes("Edited from the Pilot"));
  check(get("host-diff")?.textContent?.includes("Pair workspace"), "Missing removed lines");
  const changes = get("host-review")!;
  layout(changes, "host-review-open", [264, 520, 960]);
  changes.style.removeProperty("width");
  const picker = get("host-file")!;
  picker.focus();
  const pickerKey = (key: string) => picker.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  pickerKey("Enter");
  await until("the file picker", () => picker.getAttribute("aria-expanded") === "true");
  pickerKey("Escape");
  await until("focus back on the file picker", () => picker.getAttribute("aria-expanded") === "false" && document.activeElement === picker);
  // The isolated Host has no origin. This optional action must not break local review.
  await press("host-more");
  await press("host-fetch");
  await until("guidance after a failed fetch", () => get("host-review-error")?.textContent?.includes("without fetching") && usable("host-stage"));
  check(get("host-diff")?.textContent?.includes("Edited from the Pilot"), "Fetch failure hid the patch");
  await press("host-stage");
  await until("the next file after staging", () => get("host-file")?.title === "incoming/payload/deep/data.bin" && usable("host-staged-tab"));
  await press("host-staged-tab");
  await until("the staged patch", () => get("host-diff")?.textContent?.includes("Edited from the Pilot"));
  check(!usable("host-commit"), "Blank commit enabled");
  await fill("host-commit-message", "Update the README");
  await until("the commit action", () => usable("host-commit"));
  layout(changes, "host-review-open", [264, 720]);
  changes.style.removeProperty("width");
  await press("host-changes-tab");
  await press("host-staged-tab");
  check((get("host-commit-message") as HTMLInputElement).value === "Update the README", "Lost commit draft");
  await press("host-commit");
  await until("the committed patch", () => get("host-committed-tab")?.getAttribute("aria-pressed") === "true" && get("host-diff")?.textContent?.includes("Edited from the Pilot"));
  check(!get("host-merge") && !get("host-publish"), "Offered integration without Full control");
  await press("daemon-changes-tab");
  share({ drop: true });
  await fill("daemon-agent-input", "say After the reconnect");
  await until("the reconnect", () => usable("daemon-agent-send"));
  await press("daemon-agent-send");
  await until("a reply after the reconnect", () => transcript().split("After the reconnect").length > 2 && !get("daemon-agent-stop"));
  await until("an end to the errors of the lost connection", () => !get("daemon-chat-error"));
  writeProjectsTreeView({ hideTerminals: false });
  const bottom = get("fixture-bottom")!;
  dialog.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, code: "Backquote", key: "`", bubbles: true, cancelable: true }));
  await until("the terminal panel", () => usable("bottom-tab-terminal"));
  check(!usable("terminal-empty") && !usable("terminal-empty-new") && get("host-runs-access")?.textContent?.includes("Full control"),
    "The Pilot showed local terminal controls with Chats and edits access");
  share({ worked: true, checkout: get("daemon-directory-label")!.textContent });
  await until("the Host shell action", () => usable("host-run-shell"));
  check(get("host-runs-target")?.textContent?.includes("Office workstation"), "The target computer is missing");
  await press("bottom-tab-tasks");
  await until("the Host task", () => get("host-task-label-0")?.textContent === "Host checkout");
  await press("host-task-label-0");
  await until("the command", () => usable("host-task-start-0"));
  layout(bottom, "host-task-label-0");
  await press("host-task-start-0");
  await until("the Host task terminal", () => get("bottom-tab-terminal-count")?.textContent === "1");
  check(usable("host-task-label-0") && !usable("host-output"), "Starting a Host task switched away from Tasks");
  await press("bottom-tab-terminal");
  const worktree = await until("the Host worktree path", () => shared.worktree as string);
  await until("task output from the Host worktree", () => get("host-output")?.textContent?.includes(worktree));
  await press("host-run-shell");
  await fill("host-input", "git rev-parse --show-toplevel");
  await press("host-send");
  await until("the shell in the same worktree", () => get("host-output")?.textContent?.includes(worktree) && usable("host-input"));
  await until("two Host terminals", () => get("bottom-tab-terminal-count")?.textContent === "2");
  layout(bottom, "host-runs-target");
  bottom.style.removeProperty("width");
  const treeRun = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('#projects-list [id^="project-terminal-name-"]'))
    .find(item => item.textContent === label)?.closest("button");
  (await until("the task in the project tree", () => treeRun("Host checkout"))).click();
  await until("the task selected from Projects", () => get("host-run-label")?.textContent?.includes("Host checkout") && !get("host-input"));
  (await until("the shell in the project tree", () => treeRun("Terminal 2"))).click();
  await until("the shell selected from Projects", () => usable("host-input"));
  await press("host-stop");
  await until("the shell to exit", () => !get("host-input"));
  dialog.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, key: "ArrowLeft", bubbles: true, cancelable: true }));
  await until("the local terminal panel", () => usable("terminal-empty-new") && !get("host-output") && !get("bottom-tab-terminal-count"));
  await press("connect-pilot-" + computer + "-open");
  dialog = await until("the Host with both terminals", () => get("bottom-tab-terminal-count")?.textContent === "2" && get("projects-host-view"));
  dialog.style.width = "1080px";
  await until("the reopened chat", () => usable("daemon-agent-input"));
  shortcut("w");
  await press("daemon-project");
  (await until("the main checkout option", () => document.querySelector<HTMLElement>('[id^="daemon-workspace-"][role="option"][aria-selected="false"]'))).click();
  await until("an empty terminal list on the main checkout", () => get("host-runs-empty") && !get("bottom-tab-terminal-count"));
  check(!treeRun("Host checkout") && !get("host-output"), "The main checkout inherited worktree runs");
  await press(selectedRow.id);
  await until("the chat worktree terminals", () => get("bottom-tab-terminal-count")?.textContent === "2" && treeRun("Host checkout"));
  (await until("the worktree files after switching computers", () => fileRow("README.md"))).click();
  await until("the reopened file", () => model()?.getValue().includes("Edited from the Pilot"));
  share({ ran: true });
  await until("the lower access", () => shared.lowered);
  await until("a file that cannot be edited", () => !dialog.querySelector('[id$="-save"]') && dialog.textContent?.includes("Read only"));
  await until("the terminal access change", () => get("host-runs-access") && !get("host-output") && !get("bottom-tab-terminal-count"));
  await until("an Explorer that only reads", () => get("explorer-read-only") && !get("explorer-upload") && !get("explorer-new-file"));
  check(!usable("terminal-empty") && !get("host-run-shell"), "Access change revealed local or Host shell actions");
  share({ readOnly: true });
  await until("the removal", () => shared.removed);
  await until("the reason", () => /no longer has access/.test(get("daemon-status")?.textContent ?? ""));
  dialog.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, key: "ArrowLeft", bubbles: true, cancelable: true }));
  await until("the return to this computer", () => !get("projects-host-view") && usable("terminal-empty-new"));
  layout(host, "connect-name");
  check(usable("terminal-new"), "The local terminal controls did not return");
  const row = useConnect.getState().view!.devices[0];
  await press("connect-pilot-" + row.id + "-forget");
  await press("connect-pilot-" + row.id + "-confirm-confirm");
  await until("the forgotten computer", () => get("connect-pilot-hint"));
  share({ done: true });
}

function Workbench() {
  const computer = useConnect(state => state.view?.devices.find(device => device.id === state.remote && device.role === "host"));
  const bottomOpen = useLayout(state => state.bottomOpen);
  const left = useLayout(state => state.left);
  const projectsExplorer = useHostFiles(state => !!computer && state.host === computer.id && !!state.closeProjectsExplorer);
  const workspace = { reportError: (error: string) => errors.push(error) } as Workspace;
  const paired = useConnect(state => state.view?.devices.some(device => device.role === "host"));
  return <>
    <ConnectRuntime/>
    <div id="fixture-local" className={computer ? "hidden" : "contents"}><ConnectPanel/></div>
    {paired && <div id="fixture-workbench" className="flex min-h-0 flex-1">
      <aside id="fixture-projects" className="flex w-64 shrink-0 flex-col"><ProjectsPanel sidebar visible onAddProject={() => {}}/></aside>
      {computer && projectsExplorer && left.open && left.active === "projects" && <aside id="fixture-project-files" className="flex w-60 shrink-0 flex-col">
        <HostExplorerPanelView computerId={computer.id} workspace={workspace} projects/>
      </aside>}
      {computer && left.open && left.active === "explorer" && <aside id="fixture-explorer" className="flex w-60 shrink-0 flex-col">
        <SidePanel side="left" project="C:/Pilot" projectName="Pilot" allProjects={false}
          workspace={workspace} ui={{} as GitUi}
          explorerReveal={null} searchSeed={null} onOpenTerminal={() => errors.push("Local terminal")} onAddProject={() => {}}/>
      </aside>}
      <main id="fixture-editor" className="flex min-h-0 flex-col">{computer && <RemoteWorkbench computer={computer}/>}</main>
    </div>}
    {paired && <div id="fixture-bottom" className={bottomOpen ? "flex h-64 flex-col" : "hidden"}>
      <BottomPanel project="C:/Pilot" visible={bottomOpen} maximized={false} onMaximize={() => {}}>
        <SidePanel side="bottom" project="C:/Pilot" projectName="Pilot" allProjects={false}
          workspace={{ reportError: (error: string) => errors.push(error) } as Workspace} ui={{} as GitUi}
          explorerReveal={null} searchSeed={null} onOpenTerminal={() => errors.push("Local terminal")} onAddProject={() => {}}/>
      </BottomPanel>
    </div>}
  </>;
}

export async function run(args: Args) {
  addEventListener("error", event => errors.push(String(event.error?.stack ?? event.message)));
  const start = performance.now();
  await openBridge(args.port, args.key);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "flex h-screen flex-col bg-zinc-950 text-zinc-100";
  useLayout.setState({ bottomTools: ["terminal", "tasks"], bottomTab: "terminal", bottomOpen: false,
    left: { open: true, width: 240, active: "explorer", order: ["explorer"], topCount: 1, centerCount: 0 },
    // The fixture shows Projects itself.
    right: { open: false, width: 240, active: "projects", order: ["projects"], topCount: 1, centerCount: 0 } });
  if (args.role === "pilot") await checkLocalProjectExplorer(host, args.project);
  createRoot(host).render(<Workbench/>);
  await (args.role === "host" ? checkHost : checkPilot)(host, args);
  return { [args.role]: Math.round(performance.now() - start) };
}
