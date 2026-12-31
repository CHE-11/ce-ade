import { expect, it } from "vitest";
import { refreshBuffer, workspaceDrafts } from "../../src/lib/workspace-drafts";
import { workspaceHosts } from "../../src/lib/workspace-hosts";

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

it("retains old pairings, separates same-name hosts and forgets only the selected computer", () => {
  const storage = memory();
  const desktop = workspaceHosts(false);
  const phone = workspaceHosts(true);
  const host = (id: string) => ({
    origin: "https://example.org", auto: false,
    computer: { owner: id.repeat(64), key: "B" + id.repeat(86) + "=", name: "Office" },
  });
  const first = host("a"), second = host("b");
  storage.setItem("daemon.remote.v1", JSON.stringify(first));
  expect(desktop.load(storage).current).toEqual(first);
  phone.save(storage, first);
  const invitation = { ...second, token: "do not persist" };
  desktop.save(storage, invitation);
  expect(desktop.load(storage)).toEqual({ current: second, hosts: [second, first] });
  expect(storage.getItem("daemon.remote.v1")).not.toContain(invitation.token);
  desktop.save(storage, first);
  desktop.forget(storage, first.computer.owner);
  expect(desktop.load(storage)).toEqual({ current: undefined, hosts: [second] });
  expect(phone.load(storage)).toEqual({ current: first, hosts: [first] });
});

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
