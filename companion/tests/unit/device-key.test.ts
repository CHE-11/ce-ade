import { afterEach, expect, it, vi } from "vitest";
import { createSigner } from "../../src/lib/hybrid";
import { identity, phoneIdentity, trustedRelay } from "../../src/lib/relay";

afterEach(() => { vi.unstubAllGlobals(); });

it("accepts only non-exportable P-256 device keys, including on restore", async () => {
  const create = (extractable: boolean, namedCurve = "P-256") =>
    crypto.subtle.generateKey({ name: "ECDH", namedCurve }, extractable, ["deriveBits"]);
  const pair = await create(false);
  const device = await phoneIdentity(pair);
  expect(device.key).toHaveLength(88);
  expect(device.box.extractable).toBe(false);
  await expect(crypto.subtle.exportKey("jwk", device.box)).rejects.toThrow();
  await expect(phoneIdentity(await create(true))).rejects.toThrow(/device key/);
  await expect(phoneIdentity(await create(false, "P-384"))).rejects.toThrow(/device key/);
});

it("accepts only HTTPS relay origins outside development", () => {
  expect(trustedRelay("https://relay.example.org", "production")).toBe("https://relay.example.org");
  expect(trustedRelay("https://relay.example.org/", "production")).toBe("");
  expect(trustedRelay("http://relay.example.org", "production")).toBe("");
  expect(trustedRelay("http://127.0.0.1:3001", "production")).toBe("");
  expect(trustedRelay("", "production")).toBe("");
  expect(trustedRelay(undefined, "development")).toBe("http://127.0.0.1:3001");
  expect(trustedRelay("http://relay.example.org", "development")).toBe("");
});

it("recovers the winning device identity when two tabs initialize IndexedDB together", async () => {
  const winner = {
    box: await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
    signer: await createSigner(),
  };
  let stored: unknown;
  let reads = 0;
  vi.stubGlobal("indexedDB", {
    open() {
      const openReq: Record<string, unknown> = {
        result: {
          close: vi.fn(),
          transaction(_store: string, mode: string) {
            const tx: { oncomplete?: () => void; onabort?: () => void; error?: Error; objectStore: () => unknown } = {
              objectStore: () => ({
                get() {
                  const req: { result?: unknown; onsuccess?: () => void } = {};
                  queueMicrotask(() => {
                    req.result = mode === "readonly" && reads++ > 0 ? stored : undefined;
                    req.onsuccess?.();
                    if (mode === "readonly") tx.oncomplete?.();
                  });
                  return req;
                },
                add() {
                  // Simulate a sibling tab committing "phone" first and aborting our transaction.
                  stored = winner;
                  tx.error = new DOMException("Key already exists", "ConstraintError");
                  queueMicrotask(() => tx.onabort?.());
                },
              }),
            };
            return tx;
          },
        },
      };
      queueMicrotask(() => (openReq.onsuccess as (() => void) | undefined)?.());
      return openReq;
    },
  });
  const expected = await phoneIdentity(winner.box, winner.signer);
  const resolved = await identity();
  expect(resolved.key).toBe(expected.key);
});
