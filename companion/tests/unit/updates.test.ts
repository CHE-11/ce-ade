import { afterEach, expect, it, vi } from "vitest";
import { watchBuild } from "../../src/lib/updates";

function setup() {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = new EventTarget();
  const reload = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>();
  const session = new Map<string, string>();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("location", { reload });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("sessionStorage", { getItem: session.get.bind(session), setItem: session.set.bind(session) });
  function visible(value: boolean) {
    doc.hidden = !value;
    doc.dispatchEvent(new Event("visibilitychange"));
  }
  return { fetch, reload, visible, win };
}
const health = (id: string) => new Response("ok", { headers: { "X-Companion-Build": id } });
const flush = () => vi.advanceTimersByTimeAsync(0);

it("reports a deferred build immediately on resume, even during the reload cooldown", async () => {
  const { fetch, reload, visible } = setup();
  const publish = vi.fn();
  sessionStorage.setItem("companion.update.at", String(Date.now()));
  fetch.mockResolvedValueOnce(health("a")).mockResolvedValue(new Response("ok", {
    headers: { "X-Companion-Build": "b", "X-Companion-Version": "1.1.0" },
  }));
  const watcher = watchBuild("a", async () => true, publish);
  await flush();
  visible(false);
  visible(true);
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenLastCalledWith({
    status: "ready", available: { build: "b", version: "1.1.0" },
  });
  expect(reload).not.toHaveBeenCalled();
  watcher.stop();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reports manual checks without reloading and asks before applying a deferred build", async () => {
  const { fetch, reload } = setup();
  fetch.mockResolvedValueOnce(health("a")).mockResolvedValue(health("b"));
  const publish = vi.fn();
  const approve = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const watcher = watchBuild("a", approve, publish);
  await flush();
  await Promise.all([watcher.check(), watcher.check()]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenLastCalledWith({ status: "ready", available: { build: "b", version: null } });
  expect(approve).not.toHaveBeenCalled();
  await watcher.apply();
  expect(approve).toHaveBeenCalledWith(true);
  expect(reload).not.toHaveBeenCalled();
  await watcher.apply();
  expect(reload).toHaveBeenCalledOnce();
  watcher.stop();
});

it("keeps the pending update offline and clears it if the deployment rolls back", async () => {
  const { fetch, reload } = setup();
  fetch.mockResolvedValueOnce(health("b")).mockRejectedValueOnce(Error("offline")).mockResolvedValue(health("a"));
  const publish = vi.fn();
  const watcher = watchBuild("a", async manual => manual, publish);
  await flush();
  await watcher.apply();
  expect(publish).toHaveBeenLastCalledWith({ status: "error", available: { build: "b", version: null } });
  await watcher.check();
  expect(publish).toHaveBeenLastCalledWith({ status: "ready", available: undefined });
  expect(reload).not.toHaveBeenCalled();
  watcher.stop();
});

it("reports an older server on focus without offering a downgrade during rollout", async () => {
  const { fetch, reload, win } = setup();
  const publish = vi.fn();
  fetch.mockResolvedValueOnce(health("a")).mockResolvedValue(new Response("ok", {
    headers: { "X-Companion-Build": "old", "X-Companion-Version": "0.1.0" },
  }));
  const watcher = watchBuild("a", async () => true, publish);
  await flush();
  win.dispatchEvent(new Event("focus"));
  await flush();
  expect(publish).toHaveBeenLastCalledWith({ status: "ready", olderVersion: "0.1.0" });
  expect(reload).not.toHaveBeenCalled();
  watcher.stop();
});

it("checks a resumed document once and prevents reload loops during rollout", async () => {
  const { fetch, reload, visible, win } = setup();
  fetch.mockResolvedValueOnce(health("a")).mockResolvedValue(health("b"));
  const { stop } = watchBuild("a", async () => true);
  await flush();
  expect(fetch).toHaveBeenCalledWith("/healthz", expect.objectContaining({ cache: "no-store" }));
  expect(reload).not.toHaveBeenCalled();
  visible(false);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(fetch).toHaveBeenCalledTimes(1);
  visible(true);
  win.dispatchEvent(new Event("pageshow"));
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledTimes(1);
  stop();
  const { stop: cleanup } = watchBuild("a", async () => true);
  await flush();
  expect(reload).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(reload).toHaveBeenCalledTimes(2);
  cleanup();
});

it("keeps offline and edited sessions usable, retrying on reconnect and page restore", async () => {
  const { fetch, reload, win } = setup();
  fetch.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("ok"))
    .mockResolvedValue(health("b"));
  const approve = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const { stop } = watchBuild("a", approve);
  await flush();
  win.dispatchEvent(new Event("online"));
  await flush();
  expect(approve).not.toHaveBeenCalled();
  win.dispatchEvent(new Event("pageshow"));
  await flush();
  expect(approve).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  win.dispatchEvent(new Event("online"));
  await flush();
  expect(reload).toHaveBeenCalledOnce();
  stop();
});

it("rechecks immediately on a fast resume even while the suspended fetch is settling", async () => {
  const { fetch, reload, visible } = setup();
  fetch.mockResolvedValue(health("b"));
  const { stop } = watchBuild("a", async () => true);
  visible(false);
  visible(true);
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledOnce();
  stop();
});

it("ignores late checks after suspension or teardown", async () => {
  const { fetch, reload, visible, win } = setup();
  fetch.mockResolvedValue(health("b"));
  const { stop } = watchBuild("a", async () => true);
  visible(false);
  await flush();
  visible(true);
  stop();
  win.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(300_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(reload).not.toHaveBeenCalled();
});
