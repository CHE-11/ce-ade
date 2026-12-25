import { afterEach, expect, it, vi } from "vitest";
import { showTestNotification } from "../../src/lib/notifications";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { showChatNotification } from "../../src/lib/push";

afterEach(() => vi.unstubAllGlobals());

it("displays a live alert through the desktop worker and handles background pushes", async () => {
  const owner = "a".repeat(64);
  const scope = "https://relay.test/push/" + owner + "/";
  const showNotification = vi.fn();
  const listeners = new Map();
  const self = { registration: { scope, showNotification }, addEventListener: listeners.set.bind(listeners) };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), { self, URL });
  const active = { postMessage(data: unknown, ports: MessagePort[]) {
    listeners.get("message")({ data, ports, waitUntil: vi.fn() });
  } };
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("localStorage", { getItem: () => "on" });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => ({ scope, active }) } });
  expect(await showChatNotification(owner, "question", "first")).toBe("accepted");
  expect(showNotification).toHaveBeenCalledWith("CE-ADE", expect.objectContaining({
    body: "A chat needs your answer.", tag: "first", data: { owner },
  }));
  vi.stubGlobal("document", { visibilityState: "hidden" });
  expect(await showChatNotification(owner, "done", "second")).toBe("unsupported");
  listeners.get("push")({ data: { json: () => ({ event: "done", id: "second" }) }, waitUntil: vi.fn() });
  expect(showNotification).toHaveBeenCalledTimes(2);
  expect(showNotification).toHaveBeenLastCalledWith("CE-ADE", expect.objectContaining({
    body: "Chat finished.", tag: "second", data: { owner },
  }));
});

it("does not prompt for permission when a desktop sends a test", async () => {
  const requestPermission = vi.fn();
  vi.stubGlobal("Notification", { permission: "default", requestPermission });
  vi.stubGlobal("navigator", { serviceWorker: {} });
  expect(await showTestNotification("Work")).toBe("blocked");
  expect(requestPermission).not.toHaveBeenCalled();
});

it("reports acceptance only after the browser accepts the test", async () => {
  const showNotification = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("blocked"));
  const register = vi.fn();
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("navigator", { serviceWorker: { register, ready: Promise.resolve({ showNotification }) } });
  expect(await showTestNotification("Work")).toBe("accepted");
  expect(register).toHaveBeenCalledWith("/sw.js");
  expect(showNotification).toHaveBeenCalledWith("CE-ADE · Test notification",
    expect.objectContaining({ body: "Work sent a test notification.", data: { test: true } }));
  await expect(showTestNotification("Work")).rejects.toThrow("blocked");
});
