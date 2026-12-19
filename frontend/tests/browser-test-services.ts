import type { BrowserSurfaceLayout } from "../../types/git";

export const fixture = {
  cleared: [] as string[],
  enabled: false, native: 0, fail: false, selected: "", selector: "",
  layouts: new Map<string, BrowserSurfaceLayout>(),
};
export async function browserClearData(label: string, target: string, url: string) {
  fixture.cleared.push([label, target, url].join("|"));
}
export const browserCapabilities = async () => ({ supported: true, enabled: fixture.enabled, reopen: false });
export const browserDebugPreference = async (enabled: boolean) => fixture.enabled = enabled;
export async function browserInspector(_label: string, open: boolean) {
  if (open && fixture.fail) throw Error("Fixture attachment failure");
}
export async function browserSurfaceLayout(label: string, layout: BrowserSurfaceLayout) {
  fixture.layouts.set(label, layout);
}
export async function invoke(command: string) {
  if (command === "browser_devtools") fixture.native++;
  if (command === "browser_pick") return { url: "https://fixture.invalid/", tree: ["button"], selector: "#target", name: "Pick me", role: "button" };
}
export const useViewMetrics = () => {};
export const useTabDragging = () => false;
export const useTerminalDragActive = () => false;
export const messageOf = String;
export const useEditor = { getState: () => ({
  groups: [{ active: "chat" }],
  tabs: { chat: { kind: "agent", agent: "fixture", session: "test" } },
  openAgent() {},
}) };
export const useAgents = { getState: () => ({
  select(agent: string, session: string) { fixture.selected = agent + "/" + session; },
  addPageContext(element: {selector: string}) { fixture.selector = element.selector; },
}) };

export const normalizePath = (path: string) => path.replaceAll("\\", "/");
export const workspaceState = async () => ({});
export const saveWorkspaceState = async () => {};
export const revealInExplorer = async () => {};
