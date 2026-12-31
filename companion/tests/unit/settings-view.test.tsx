import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsView } from "../../src/components/SettingsView";
import { releaseDate, version } from "../../src/release.json";

afterEach(() => { vi.unstubAllGlobals(); });

it.each([true, false])("shows the app release first when notifications are visible: %s", (visible) => {
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
  vi.stubGlobal("localStorage", { getItem: () => null });
  const html = renderToStaticMarkup(<SettingsView me={visible ? "a".repeat(64) : ""} />);
  const date = new Date(releaseDate).toUTCString().split(" ");

  expect(html).toContain("<summary>App</summary>");
  expect(html).toContain(version);
  expect(html).toContain(`dateTime="${releaseDate}">${date[2]} ${Number(date[1])}, ${date[3]}</time>`);
  expect(html).toContain("<summary>Appearance</summary>");
  expect(html.includes(">Notifications</summary>")).toBe(visible);
  expect(html.indexOf(version)).toBeLessThan(html.indexOf(visible ? ">Notifications" : ">Appearance"));
});
