import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsView } from "../../src/components/SettingsView";
import { pushSettings } from "../../src/lib/push";

vi.mock("../../src/lib/push", () => ({ pushSettings: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it.each([
  { enabled: false, connected: true, permission: "default", disabled: false },
  { enabled: false, connected: false, permission: "granted", disabled: true },
  { enabled: false, connected: true, permission: "denied", disabled: true },
  { enabled: true, connected: false, permission: "granted", disabled: false },
])("reflects the desktop notification preference and availability %o", ({ enabled, connected, permission, disabled }) => {
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
  vi.stubGlobal("window", { PushManager: {} });
  vi.stubGlobal("navigator", { serviceWorker: {} });
  vi.stubGlobal("Notification", { permission });
  vi.mocked(pushSettings).mockReturnValue({ enabled, connected });

  const html = renderToStaticMarkup(<SettingsView me={"a".repeat(64)} />);
  const control = html.match(/<button[^>]*role="switch"[^>]*>/)?.[0];
  expect(control).toContain('aria-labelledby="companion-notifications-title"');
  expect(control).toContain(`aria-checked="${enabled}"`);
  expect(control?.includes("disabled")).toBe(disabled);
});
