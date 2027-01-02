import { expect, it } from "vitest";
import { forgetComputerData } from "../../src/lib/forget";
import { refreshBuffer, workspaceDrafts } from "../../src/lib/workspace-drafts";

function memory(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() { return entries.size; },
    key: i => [...entries.keys()][i] ?? null,
    clear: () => entries.clear(),
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}
const dirty = { path: "src/main.ts", base: { text: "original", revision: "1" }, draft: "mine" };

it("recovers only unsaved edits for this host, device and workspace", () => {
  const storage = memory();
  const open = () => workspaceDrafts("office", "phone", "main");
  open().save(storage, [dirty, { ...dirty, path: "clean", draft: "original" }]);
  expect(storage.length).toBe(1);
  expect(workspaceDrafts("home", "phone", "main").load(storage)).toEqual([]);
  expect(workspaceDrafts("office", "desktop", "main").load(storage)).toEqual([]);
  expect(workspaceDrafts("office", "phone", "branch").load(storage)).toEqual([]);
  const client = open();
  const [restored] = client.load(storage);
  expect(restored).toEqual(dirty);
  const remote = { text: "agent", revision: "2" };
  expect(refreshBuffer(restored, remote)).toEqual({ ...dirty, conflict: remote });
  const acknowledged = refreshBuffer(restored, { text: "mine", revision: "3" });
  client.save(storage, [acknowledged]);
  expect(storage.length).toBe(0);
});

it("a stale editor cannot remove or overwrite another window's newer draft", () => {
  const storage = memory();
  const first = workspaceDrafts("office", "phone", "branch");
  first.save(storage, [dirty]);
  const second = workspaceDrafts("office", "phone", "branch");
  second.load(storage);
  first.save(storage, [{ ...dirty, draft: "newer" }]);
  const other = { ...dirty, path: "notes.txt" };
  expect(() => second.save(storage, [{ ...dirty, draft: "older" }, other])).toThrow(/another window/);
  expect(workspaceDrafts("office", "phone", "branch").load(storage)).toContainEqual(other);
  second.save(storage, []);
  expect(first.load(storage)[0].draft).toBe("newer");
});

it("treats a recreated file with the same contents as a different revision", () => {
  const recreated = { ...dirty.base, revision: "2" };
  expect(refreshBuffer(dirty, recreated).conflict).toEqual(recreated);
  const reverted = { ...dirty, draft: dirty.base.text };
  expect(refreshBuffer(reverted, recreated)).toEqual({ ...reverted, base: recreated });
});

it("purges drafts, pending mutations and view state only for the forgotten computer", () => {
  const storage = memory();
  const forgotten = "a".repeat(64), kept = "b".repeat(64);
  workspaceDrafts(forgotten, forgotten, "main").save(storage, [dirty]);
  workspaceDrafts(kept, kept, "main").save(storage, [dirty]);
  storage.setItem(`ce-ade.pending.${forgotten}.op-1`, "save");
  storage.setItem(`ce-ade.pending.${kept}.op-2`, "save");
  storage.setItem(`companion.list.${forgotten}.0`, "{}");
  storage.setItem(`companion.views.${forgotten}`, "{}");
  storage.setItem(`companion.seen.${forgotten}`, "[]");
  storage.setItem(`companion.seen.${kept}`, "[]");
  storage.setItem(`relay.push.${forgotten}`, "on");
  storage.setItem("appearance", "dark");

  forgetComputerData(storage, forgotten);

  expect(workspaceDrafts(forgotten, forgotten, "main").load(storage)).toEqual([]);
  expect(workspaceDrafts(kept, kept, "main").load(storage)).toEqual([dirty]);
  expect(storage.getItem(`ce-ade.pending.${forgotten}.op-1`)).toBeNull();
  expect(storage.getItem(`ce-ade.pending.${kept}.op-2`)).toBe("save");
  expect(storage.getItem(`companion.list.${forgotten}.0`)).toBeNull();
  expect(storage.getItem(`companion.views.${forgotten}`)).toBeNull();
  expect(storage.getItem(`companion.seen.${forgotten}`)).toBeNull();
  expect(storage.getItem(`companion.seen.${kept}`)).toBe("[]");
  expect(storage.getItem(`relay.push.${forgotten}`)).toBeNull();
  expect(storage.getItem("appearance")).toBe("dark");
});
