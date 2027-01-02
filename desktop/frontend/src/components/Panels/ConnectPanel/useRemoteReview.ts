import { useEffect, useRef, useState } from "react";
import type { Change, Entry, Integration, Review, Session } from "../../../../../../companion/src/lib/daemon";

const message = (error: unknown) => error instanceof Error ? error.message : "Could not read changes on the Agent.";
type Snapshot = { entries: Entry[]; review?: Review; error?: string };
type Preview = { entry: Entry; text: string; revision?: string; error?: string; warning?: string };

// The Agent limits concurrent slow reads, including model discovery at startup.
async function readGit<T>(read: () => Promise<T>, active: () => boolean) {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); }
    catch (error) {
      if (attempt >= 3 || !active() || message(error) !== "The host is busy. Try again.") throw error;
      await new Promise(resolve => setTimeout(resolve, 300 * (2 ** attempt)));
      if (!active()) throw error;
    }
  }
}

export function useRemoteReview(session: Session, workspace: string, enabled: boolean, visible: boolean) {
  const { client, online, listeners } = session;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState<Integration["kind"]>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const running = useRef(false);
  const refresh = () => setVersion(n => n + 1);

  useEffect(() => {
    if (!online || !visible || busy) return;
    let live = true;
    setLoading(true);
    async function load() {
      try {
        const entries = await readGit(() => client.call("changes", { workspace }), () => live);
        if (!live) return;
        const next: Snapshot = { entries };
        if (enabled) {
          // A protected or oversized staged patch must not hide accessible working files.
          try { next.review = await readGit(() => client.call("review", { workspace }), () => live); }
          catch (err) { next.error = message(err); }
        }
        if (live) setSnapshot(next);
      } catch (err) {
        if (live) setSnapshot({ entries: [], error: message(err) });
      } finally { if (live) setLoading(false); }
    }
    void load();
    return () => { live = false; };
  }, [client, online, visible, workspace, enabled, version, busy]);

  useEffect(() => {
    if (!online || !visible || busy || loading) return;
    const changed = (events: Change[]) => {
      if (events.some(event => event.reset || event.changed === workspace || event.history)) refresh();
    };
    listeners.add(changed);
    // Poll only the paths, not every patch, for changes made outside the app.
    let live = true;
    const timer = setInterval(async () => {
      if (document.hidden || running.current) return;
      try {
        const entries = await client.call("changes", { workspace });
        if (live && (snapshot?.error === "The host is busy. Try again." || JSON.stringify(entries) !== JSON.stringify(snapshot?.entries))) refresh();
      } catch { if (live) refresh(); }
    }, 8000);
    return () => { live = false; listeners.delete(changed); clearInterval(timer); };
  }, [client, online, visible, busy, loading, listeners, workspace, snapshot]);

  async function act(action: Integration, success: string) {
    const review = snapshot?.review;
    if (!review || running.current || loading || !online || !visible) return false;
    running.current = true;
    setBusy(action.kind);
    setError("");
    setNotice("");
    try {
      await client.call("integrate", { workspace, revision: review.revision, action });
      setNotice(success);
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    } finally {
      running.current = false;
      setBusy(undefined);
      // Never retry a write. Read back the checkout, including after a lost reply.
      setLoading(true);
      refresh();
    }
  }
  return { snapshot, loading, busy, error, notice, act, refresh() { setNotice(""); setError(""); refresh(); } };
}

export function useRemotePatch(session: Session, workspace: string, entry: Entry | undefined, canStage: boolean) {
  const { client, online } = session;
  const [preview, setPreview] = useState<Preview>();
  useEffect(() => {
    if (!entry || !online) return;
    const { path, status } = entry;
    let live = true;
    async function load(next: Preview) {
      try {
        if (status === "??") {
          const file = await client.call("openFile", { workspace, path });
          next.text = file.text;
          next.revision = file.revision;
        } else {
          // Capture the file revision before its diff. A later edit then fails the
          // Agent's revision check instead of silently staging a newer version.
          if (canStage) {
            try { next.revision = (await client.call("openFile", { workspace, path })).revision; }
            catch (err) { next.warning = message(err); }
          }
          if (!live) return;
          next.text = await readGit(() => client.call("diff", { workspace, path }), () => live);
          if (next.text.endsWith("…") && new TextEncoder().encode(next.text).length >= 160 * 1024) {
            next.warning = "Only part of this diff fits here. Review the full file on the Agent.";
          }
        }
      } catch (err) { next.error = message(err); }
      if (live) setPreview(next);
    }
    void load({ entry, text: "" });
    return () => { live = false; };
  }, [client, online, workspace, entry, canStage]);
  // Keep the scrollable patch mounted during a refresh, but do not enable
  // staging until the file revision belongs to the new snapshot.
  return preview?.entry.path === entry?.path ? preview : undefined;
}
