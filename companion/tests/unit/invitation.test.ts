import { expect, test } from "vitest";
import { invitation } from "../../src/lib/relay";

const site = "https://phone.test", origin = "https://relay.test";
const owner = "ab".repeat(32), key = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]), token = Buffer.alloc(32, 9);
const link = site + "/#v5=" + Buffer.concat([Buffer.from(owner, "hex"), key, token]).toString("base64url");

test("reads a link and pins both keys of the computer", () => {
  expect(invitation(link, site, origin)).toEqual({
    computer: { origin, owner, key: key.toString("base64"), name: "Computer" }, token: token.toString("base64url"),
  });
  // The camera of an older phone reads up to 230 characters.
  expect(link.length).toBeLessThanOrEqual(230);
});

test("reads the nine digits as people type them", () => {
  expect(invitation(" 123 456-789 ")).toEqual({ code: "123456789" });
  expect(invitation("12345678")).toBeUndefined();
});

test("rejects malformed links and those of another site", () => {
  expect(invitation(link, "https://another.test", origin)).toBeUndefined();
  expect(invitation(link.replace("#v5=", "#v4="), site, origin)).toBeUndefined();
  expect(invitation(link.slice(0, -1), site, origin)).toBeUndefined();
  expect(invitation(origin + "/#pair=" + crypto.randomUUID(), origin)).toBeUndefined();
  expect(invitation(link.replace("#v5=", "#host="), site, origin)).toBeUndefined();
  expect(invitation(link, site, site)).toBeUndefined();
  expect(invitation(link, site, "")).toBeUndefined();
  expect(invitation("not a URL", site, origin)).toBeUndefined();
});
