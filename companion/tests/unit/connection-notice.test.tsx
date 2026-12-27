import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CompanionShell } from "../../src/components/CompanionShell";
import { ConfirmProvider } from "../../src/components/ConfirmDialog";

vi.mock("../../src/components/SettingsView", () => ({ SettingsView: () => null }));

function renderShell(status: string, background = "Connect") {
  const owner = "a".repeat(64);
  const online = status === "Connected";
  return renderToStaticMarkup(
    <ConfirmProvider>
      <CompanionShell
        client={{ async prepare() { throw Error("Unexpected command"); } }}
        feed={{ kind: "mobile", me: owner, online, threads: [], peers: [], commands: [] }}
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

it("keeps normal connection attempts and idle saved desktops quiet", () => {
  for (const html of [renderShell("Connecting…"), renderShell("Connected", "Connecting…"), renderShell("Connected")]) {
    expect(html).not.toContain('<aside role="alert"');
    expect(html).not.toContain('aria-label="Desktop connection problem"');
    expect(html).not.toContain("lucide-monitor-x");
  }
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
