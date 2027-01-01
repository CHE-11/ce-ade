import { expect, it } from "vitest";
import { phoneIdentity } from "../../src/lib/relay";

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
