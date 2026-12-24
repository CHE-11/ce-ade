import { afterEach, expect, it, vi } from "vitest";
import { showTestNotification } from "../../src/lib/notifications";

afterEach(() => vi.unstubAllGlobals());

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
