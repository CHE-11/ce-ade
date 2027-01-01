import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { formatReleaseDate, SettingsView } from "../../src/components/SettingsView";
import { UpdateBanner, UpdateContext } from "../../src/components/CompanionUpdates";
import { releaseDate, version } from "../../src/release.json";

afterEach(() => { vi.unstubAllGlobals(); });

it("shows the installed and available versions and keeps reload accessible after dismissing the banner", () => {
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
  vi.stubGlobal("localStorage", { getItem: () => null });
  const render = (dismissed: boolean) => renderToStaticMarkup(
    <UpdateContext.Provider value={{
      status: "ready", available: { build: "next", version: "2.0.0" },
      dismissed, check: vi.fn(), apply: vi.fn(), dismiss: vi.fn(),
    }}>
      <UpdateBanner />
      <SettingsView me="" />
    </UpdateContext.Provider>
  );
  expect(render(false)).toContain("Update available");
  const html = render(true);
  expect(html).not.toContain("Update available");
  expect(html).toContain("Installed version");
  expect(html).toContain(version);
  expect(html).toContain("Available version · 2.0.0");
  expect(html).toContain("Check for updates");
  expect(html).toContain("Reload to update");
});

it.each([
  ["2026-07-01T05:05:00.000Z", "Jun 30, 2026, 11:05 PM MDT"],
  ["2026-12-31T19:59:43.481Z", "Dec 31, 2026, 12:59 PM MST"],
])("shows the Denver release date and time for %s", (instant, expected) => {
  expect(formatReleaseDate(instant)).toBe(expected);
});

it.each([true, false])("shows the app release first when notifications are visible: %s", (visible) => {
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
  vi.stubGlobal("localStorage", { getItem: () => null });
  const html = renderToStaticMarkup(<SettingsView me={visible ? "a".repeat(64) : ""} />);

  expect(html).toContain("<summary>App</summary>");
  expect(html).toContain(version);
  expect(new Date(releaseDate).toISOString()).toBe(releaseDate);
  expect(html).toContain(`dateTime="${releaseDate}">${formatReleaseDate(releaseDate)}</time>`);
  expect(html).toContain("<summary>Appearance</summary>");
  expect(html.includes(">Notifications</summary>")).toBe(visible);
  expect(html.indexOf(version)).toBeLessThan(html.indexOf(visible ? ">Notifications" : ">Appearance"));
});
