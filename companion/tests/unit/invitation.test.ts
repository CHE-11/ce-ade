import { expect, test } from "vitest";
import { invitation } from "../../src/lib/relay";

const origin = "https://relay.test";
const owner = "ab".repeat(32), key = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]), token = Buffer.alloc(32, 9);
const link = origin + "/#host=" + Buffer.concat([Buffer.from(owner, "hex"), key, token]).toString("base64url");

test("reads a link and pins both keys of the computer", () => {
  expect(invitation(link, origin)).toEqual({
    computer: { origin, owner, key: key.toString("base64"), name: "Computer" }, token: token.toString("base64url"),
  });
  // The camera of an older phone reads up to 230 characters.
  expect(link.length).toBeLessThanOrEqual(230);
});

test("reads the nine digits as people type them", () => {
  expect(invitation(" 123 456-789 ")).toEqual({ code: "123456789" });
  expect(invitation("12345678")).toBeUndefined();
});

test("rejects malformed links and those of another relay", () => {
  expect(invitation(link, "https://another.test")).toBeUndefined();
  expect(invitation(link.slice(0, -1), origin)).toBeUndefined();
  expect(invitation(origin + "/#pair=" + crypto.randomUUID(), origin)).toBeUndefined();
  expect(invitation("not a URL", origin)).toBeUndefined();
});
