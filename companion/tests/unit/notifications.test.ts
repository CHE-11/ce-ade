import { afterEach, expect, it, vi } from "vitest";
import { showTestNotification } from "../../src/lib/notifications";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { showChatNotification, takeNotificationTarget, updateAppBadge, watchAppBadge } from "../../src/lib/push";

afterEach(() => vi.unstubAllGlobals());

it("displays a live alert through the desktop worker and handles background pushes", async () => {
  const owner = "a".repeat(64);
  const scope = "https://relay.test/push/" + owner + "/";
  const showNotification = vi.fn();
  const listeners = new Map();
  const chat = "c".repeat(64);
  const openWindow = vi.fn();
  const focus = vi.fn();
  const postMessage = vi.fn();
  const navigate = vi.fn();
  const self = {
    registration: { scope, showNotification },
    addEventListener: listeners.set.bind(listeners),
    location: { origin: "https://relay.test" },
    clients: {
      matchAll: async () => [{ url: "https://relay.test/", focus, postMessage, navigate }],
      openWindow,
    },
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), { self, URL });
  const active = { postMessage(data: unknown, ports: MessagePort[]) {
    listeners.get("message")({ data, ports, waitUntil: vi.fn() });
  } };
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("localStorage", { getItem: () => "on" });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => ({ scope, active }) } });
  expect(await showChatNotification(owner, "question", "first", chat)).toBe("accepted");
  expect(showNotification).toHaveBeenCalledWith("CE-ADE", expect.objectContaining({
    body: "A chat needs your answer.", tag: "first", data: { owner, chat },
  }));
  vi.stubGlobal("document", { visibilityState: "hidden" });
  expect(await showChatNotification(owner, "done", "second", chat)).toBe("unsupported");
  listeners.get("push")({ data: { json: () => ({ event: "done", id: "second", chat }) }, waitUntil: vi.fn() });
  expect(showNotification).toHaveBeenCalledTimes(2);
  expect(showNotification).toHaveBeenLastCalledWith("CE-ADE", expect.objectContaining({
    body: "Chat finished.", tag: "second", data: { owner, chat },
  }));
  const pending: Promise<unknown>[] = [];
  listeners.get("notificationclick")({
    notification: { close: vi.fn(), data: { owner, chat } },
    waitUntil: (task: Promise<unknown>) => pending.push(task),
  });
  await Promise.all(pending);
  expect(postMessage).toHaveBeenCalledWith({ kind: "open-chat", owner, chat });
  expect(navigate).not.toHaveBeenCalled();
  expect(focus).toHaveBeenCalled();
  expect(openWindow).not.toHaveBeenCalled();
});

it("opens Companion on the notified chat when no window is already running", async () => {
  const owner = "a".repeat(64);
  const chat = "c".repeat(64);
  const listeners = new Map();
  const openWindow = vi.fn();
  const store = new Map<string, Response>();
  const caches = { open: async () => ({
    put: (key: string, response: Response) => store.set(key, response),
    match: (key: string) => store.get(key),
    delete: (key: string) => store.delete(key),
  }) };
  vi.stubGlobal("caches", caches);
  const self = {
    caches,
    registration: { scope: "https://relay.test/push/" + owner + "/", showNotification: vi.fn() },
    addEventListener: listeners.set.bind(listeners),
    location: { origin: "https://relay.test" },
    clients: { matchAll: async () => [], openWindow },
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), { self, URL, Response });
  const pending: Promise<unknown>[] = [];
  listeners.get("notificationclick")({
    notification: { close: vi.fn(), data: { owner, chat } },
    waitUntil: (task: Promise<unknown>) => pending.push(task),
  });
  await Promise.all(pending);
  expect(openWindow).toHaveBeenCalledWith("/?desktop=" + owner + "&chat=" + chat);
  expect(await takeNotificationTarget()).toEqual({ owner, chat });
  expect(await takeNotificationTarget()).toBeUndefined();
});

it("reconciles the live badge and tolerates unavailable APIs", async () => {
  const setAppBadge = vi.fn(), clearAppBadge = vi.fn();
  vi.stubGlobal("navigator", { setAppBadge, clearAppBadge });
  await updateAppBadge(4);
  await updateAppBadge(0);
  expect(setAppBadge).toHaveBeenCalledExactlyOnceWith(4);
  expect(clearAppBadge).toHaveBeenCalledTimes(1);
  vi.stubGlobal("navigator", { setAppBadge });
  await updateAppBadge(0);
  expect(setAppBadge).toHaveBeenLastCalledWith(0);
  vi.stubGlobal("navigator", {});
  await updateAppBadge(2);
});

it("restores the live empty list after a late push and on Home Screen resume", async () => {
  let badge = 2;
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const win = new EventTarget();
  const serviceWorker = new EventTarget();
  const navigator = {
    serviceWorker,
    setAppBadge: (value: number) => { badge = value; },
    clearAppBadge: () => { badge = 0; },
  };
  vi.stubGlobal("navigator", navigator);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  const client = {
    url: "https://relay.test/",
    get visibilityState() { return doc.visibilityState; },
    postMessage: (data: unknown) => serviceWorker.dispatchEvent(new MessageEvent("message", { data })),
  };
  const listeners = new Map();
  const self = {
    navigator,
    registration: { scope: "https://relay.test/push/" + "a".repeat(64) + "/", showNotification: vi.fn() },
    clients: { matchAll: vi.fn(async () => [client]) },
    addEventListener: listeners.set.bind(listeners),
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), { self, URL });
  async function push() {
    const pending: Promise<unknown>[] = [];
    listeners.get("push")({ data: { json: () => ({ event: "done", badge: 2 }) },
      waitUntil: (task: Promise<unknown>) => pending.push(task) });
    await Promise.all(pending);
  }

  const stop = watchAppBadge(0);
  expect(badge).toBe(0);
  await push();
  expect(self.clients.matchAll).toHaveBeenCalledWith({ type: "window", includeUncontrolled: true });
  expect(badge).toBe(0);
  doc.visibilityState = "hidden";
  await push();
  expect(badge).toBe(2);
  doc.visibilityState = "visible";
  win.dispatchEvent(new Event("pageshow"));
  expect(badge).toBe(0);
  stop();
  await push();
  win.dispatchEvent(new Event("focus"));
  expect(badge).toBe(2);
});

it("clears a resolved count when the live snapshot arrives after the app was hidden", () => {
  const clearAppBadge = vi.fn();
  vi.stubGlobal("navigator", { clearAppBadge });
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "hidden" }));
  vi.stubGlobal("window", new EventTarget());
  const stop = watchAppBadge(0);
  expect(clearAppBadge).toHaveBeenCalledOnce();
  stop();
});

it("sets and clears the background badge without blocking notifications", async () => {
  const listeners = new Map();
  const setAppBadge = vi.fn().mockRejectedValueOnce(Error("unsupported"));
  const clearAppBadge = vi.fn();
  const showNotification = vi.fn();
  const self = {
    navigator: { setAppBadge, clearAppBadge },
    registration: { scope: "https://relay.test/push/" + "a".repeat(64) + "/", showNotification },
    addEventListener: listeners.set.bind(listeners),
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), { self, URL });
  for (const badge of [3, 0, undefined, -1]) {
    const pending: Promise<unknown>[] = [];
    listeners.get("push")({ data: { json: () => ({ event: "done", badge }) },
      waitUntil: (task: Promise<unknown>) => pending.push(task) });
    await Promise.all(pending);
  }
  expect(showNotification).toHaveBeenCalledTimes(4);
  expect(setAppBadge).toHaveBeenCalledExactlyOnceWith(3);
  expect(clearAppBadge).toHaveBeenCalledTimes(1);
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
