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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("checks a resumed document once and prevents reload loops during rollout", async () => {
  const { fetch, reload, visible, win } = setup();
  fetch.mockResolvedValueOnce(health("a")).mockResolvedValue(health("b"));
  const stop = watchBuild("a", async () => true);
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
  const cleanup = watchBuild("a", async () => true);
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
  const stop = watchBuild("a", approve);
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
  const stop = watchBuild("a", async () => true);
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
  const stop = watchBuild("a", async () => true);
  visible(false);
  await flush();
  visible(true);
  stop();
  win.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(300_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(reload).not.toHaveBeenCalled();
});
