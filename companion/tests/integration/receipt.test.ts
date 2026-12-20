import { it, expect } from "vitest";
import { reserveCommand } from "../../src/lib/retry";

it("recovers uncertain submissions without storing content or allowing a second decision", async () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
  const reserve = (scope = "pc:1", answer = "secret answer") =>
    reserveCommand(scope, "questions/q", { answer }, storage);
  const first = await reserve();
  expect((await reserve()).ticket.key).toBe(first.ticket.key);
  expect(JSON.stringify([...map])).not.toContain("secret answer");
  await expect(reserve("pc:1", "changed")).rejects.toThrow(
    "different response",
  );
  expect((await reserve("laptop:1")).ticket.key).not.toBe(first.ticket.key);
  expect((await reserve("pc:2")).ticket.key).not.toBe(first.ticket.key);
  first.release();
  expect((await reserve()).ticket.key).not.toBe(first.ticket.key);
});
