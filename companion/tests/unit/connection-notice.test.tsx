import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CompanionShell } from "../../src/components/CompanionShell";
import { ConfirmProvider } from "../../src/components/ConfirmDialog";
import type { Feed } from "../../src/lib/feed";

vi.mock("../../src/components/SettingsView", () => ({ SettingsView: () => null }));

function renderShell(status: string, background = "Connect", threads: Feed["threads"] = [], openChat?: string) {
  const owner = "a".repeat(64);
  const online = status === "Connected";
  return renderToStaticMarkup(
    <ConfirmProvider>
      <CompanionShell
        client={{ async prepare() { throw Error("Unexpected command"); } }}
        feed={{ me: owner, online, threads, peers: [], commands: [] }}
        openChat={openChat}
        error={online ? "" : status}
        disconnect={async () => {}}
        picker={{
          owner, current: owner, choose: () => {},
          items: [
            { id: owner, name: "Studio", status },
            { id: "laptop", name: "Laptop", status: background },
          ],
        }}
      />
    </ConfirmProvider>,
  );
}

it("prioritizes the notification over the saved chat from the first render", () => {
  const threads: Feed["threads"] = [{
    device: "Studio", thread: "shared", surface: "Projects", title: "Shared", messages: [],
    catalog: {
      version: 2, seen: 1, results: {}, access: { send: false, create: false, decide: false },
      projects: [{ id: "p", name: "Project", agents: [] }],
      chats: ["previous", "target"].map(id => ({
        id, segment: id + "-provider", title: id, project: "p", agent: "Agent",
        status: "idle", actions: [], updated: 1, messages: [],
      })),
    },
  }];
  const saved = JSON.stringify({ 0: JSON.stringify(["Desktop", "shared", "previous"]) });
  vi.stubGlobal("localStorage", { getItem: (key: string) => key.startsWith("companion.views.") ? saved : null });
  try {
    const render = (chat?: string) => renderShell("Connected", "Connect", threads, chat)
      .match(/class="identity"><strong>(.*?)<\/strong>/)?.[1];
    expect(render()).toBe("previous");
    expect(render("target")).toBe("target");
    expect(render("target-provider")).toBe("target");
    expect(render("not-yet-shared")).toBeUndefined();
    expect(render("")).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps normal connection attempts and idle saved desktops quiet", () => {
  for (const html of [renderShell("Connecting…"), renderShell("Connected", "Connecting…"), renderShell("Connected")]) {
    expect(html).not.toContain('<aside role="alert"');
    expect(html).not.toContain('aria-label="Desktop connection problem"');
    expect(html).not.toContain("lucide-monitor-x");
  }
});

it("offers All Computers only in the Projects and Needs Attention desktop pickers", () => {
  const html = renderShell("Connected");
  const sections = html.split('<section').slice(1);
  const lists = sections.filter(section => section.includes('class="desktopField"'));
  expect(lists).toHaveLength(2);
  for (const list of lists) {
    expect(list).toMatch(/id="companion-list-[01]"/);
    expect(list).toMatch(/role="option"[^>]*>.*All Computers/);
  }
  const desktops = sections.find(section => section.includes('id="companion-list-3"'));
  expect(desktops).toContain("Disconnect Studio");
  expect(desktops).not.toMatch(/radio|combobox|aria-pressed|All Computers/);
});

it("keeps connection messages out of the closed desktop picker", () => {
  for (const status of ["Connecting…", "Relay offline. Reconnecting…"]) {
    const html = renderShell(status);
    const picker = html.match(/aria-label="Desktop"[^>]*>(.*?)<\/button>/)?.[1];
    expect(picker).toContain("Studio");
    expect(picker).not.toContain(status);
  }
});

it("shows a failed background desktop without offering to leave the healthy one", () => {
  const html = renderShell("Connected", "Desktop offline. Reconnecting…");
  expect(html).toMatch(/<dialog[^>]*open[^>]*aria-label="Desktop connection problem"[^>]*>.*Laptop.*Desktop offline\. Reconnecting….*<\/dialog>/);
  expect(html).toMatch(/id="companion-tab-3"[^>]*><svg[^>]*lucide-monitor-x[^"]* danger/);
  expect(html).toContain('aria-label="Dismiss connection notice"');
  expect(html).not.toContain(">My computers</button>");
});

it("keeps the way back to My computers when the selected desktop fails", () => {
  const html = renderShell("Access denied or invitation expired. Pair again.");
  expect(html).not.toContain('<aside role="alert"');
  expect(html).toMatch(/<dialog[^>]*open[^>]*>.*Studio.*Access denied.*>My computers<\/button>/);
});
