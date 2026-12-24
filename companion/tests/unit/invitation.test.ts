import { expect, test } from "vitest";
import { invitation } from "../../src/lib/invitation";

const origin = "https://relay.test";
const token = "01234567-89ab-4def-8012-3456789abcde";

test("accepts desktop invitations for this relay", () => {
  expect(invitation(origin + "/#pair=" + token, origin)).toBe(token);
});

test("rejects malformed and cross-relay invitations", () => {
  expect(invitation(origin + "/#pair=" + token, "https://another.test")).toBe("");
  expect(invitation(origin + "/#pair=invalid", origin)).toBe("");
  expect(invitation("not a URL", origin)).toBe("");
});
