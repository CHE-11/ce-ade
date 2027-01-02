import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DesktopRows } from "../../src/components/CompanionShell";

it("keeps desktop management actions without making rows selectable", () => {
  const html = renderToStaticMarkup(
    <DesktopRows
      rows={[
        { id: "studio", name: "Studio PC", status: "Connected" },
        { id: "laptop", name: "Laptop", status: "Disconnected" },
      ]}
      showAll
      allStatus="1 connected"
      onForget={() => {}}
      onDisconnect={() => {}}
    />,
  );
  const all = html.slice(html.indexOf('id="companion-desktop-all"'), html.indexOf('id="companion-desktop-studio"'));
  const studio = html.slice(html.indexOf('id="companion-desktop-studio"'), html.indexOf('id="companion-desktop-laptop"'));
  const laptop = html.slice(html.indexOf('id="companion-desktop-laptop"'));
  expect(all.indexOf("Forget all desktops")).toBeGreaterThan(-1);
  expect(all.indexOf("Disconnect from all desktops")).toBeGreaterThan(all.indexOf("Forget all desktops"));
  expect(all).toContain("1 connected");
  expect(studio.indexOf("Forget Studio PC")).toBeGreaterThan(-1);
  expect(studio.indexOf("Disconnect Studio PC")).toBeGreaterThan(studio.indexOf("Forget Studio PC"));
  expect(studio).toContain("Connected");
  expect(laptop).toContain("Forget Laptop");
  expect(laptop).toContain('aria-label="Disconnect Laptop"');
  expect(laptop).toContain("disabled");
  expect(html).not.toMatch(/radio|aria-pressed|companion-select-|combobox/);
  expect(html.match(/<button\b/g)).toHaveLength(6);
});
