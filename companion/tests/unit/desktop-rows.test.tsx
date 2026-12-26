import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DesktopRows } from "../../src/components/CompanionShell";

it("puts forget, disconnect, and a radio on every desktop row including all desktops", () => {
  const html = renderToStaticMarkup(
    <DesktopRows
      rows={[
        { id: "studio", name: "Studio PC", status: "Connected" },
        { id: "laptop", name: "Laptop", status: "Disconnected" },
      ]}
      selected=""
      showAll
      allStatus="1 connected"
      onSelect={() => {}}
      onForget={() => {}}
      onDisconnect={() => {}}
    />,
  );
  const all = html.slice(html.indexOf('id="companion-desktop-all"'), html.indexOf('id="companion-desktop-studio"'));
  const studio = html.slice(html.indexOf('id="companion-desktop-studio"'), html.indexOf('id="companion-desktop-laptop"'));
  const laptop = html.slice(html.indexOf('id="companion-desktop-laptop"'));
  expect(all.indexOf("Forget all desktops")).toBeGreaterThan(-1);
  expect(all.indexOf("Disconnect from all desktops")).toBeGreaterThan(all.indexOf("Forget all desktops"));
  expect(all.indexOf("Select all desktops")).toBeGreaterThan(all.indexOf("Disconnect from all desktops"));
  expect(studio.indexOf("Forget Studio PC")).toBeGreaterThan(-1);
  expect(studio.indexOf("Disconnect Studio PC")).toBeGreaterThan(studio.indexOf("Forget Studio PC"));
  expect(studio.indexOf("Select Studio PC")).toBeGreaterThan(studio.indexOf("Disconnect Studio PC"));
  expect(laptop).toContain("Forget Laptop");
  expect(laptop).toContain('aria-label="Disconnect Laptop"');
  expect(laptop).toContain("disabled");
  expect(laptop.indexOf("Select Laptop")).toBeGreaterThan(laptop.indexOf("Disconnect Laptop"));
  expect(html).toContain('id="companion-select-all"');
  expect(html).toMatch(/id="companion-select-all"[^>]*checked/);
});
