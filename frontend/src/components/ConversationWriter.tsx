import { currentDelivery } from "@/lib/window-state";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import type { ConversationKey } from "../../../types/git";
import { conversationAccess } from "@/lib/git-client";

export function useWriter<T>(key: ConversationKey | null, dirty: boolean, snapshot: T, receive: (data: T) => void) {
  const id = JSON.stringify(key);
  const [owned, setOwned] = useState("");
  const [error, setError] = useState("");
  const writable = !key || owned === id;
  const latest = useRef({ id, dirty, snapshot, receive });
  latest.current = { id, dirty, snapshot, receive };
  const take = useRef(() => {});
  const pending = useRef<number | null>(null);
  const publish = useRef(() => {});

  useEffect(() => {
    const identity: ConversationKey | null = JSON.parse(id);
    setOwned("");
    setError("");
    if (!identity) return;
    let disposed = false;
    let generation = 0;
    let writer = false;
    let viewers = false;
    const channel = new BroadcastChannel("ce-ade:" + id);
    publish.current = () => {
      if (writer && viewers && latest.current.id === id) channel.postMessage({ value: latest.current.snapshot });
    };
    channel.onmessage = ({ data }) => {
      if (data.request && writer) {
        viewers = true;
        publish.current();
      } else if (currentDelivery(id, latest.current.id, writer) && "value" in data) latest.current.receive(data.value);
    };
    const check = async (action: "open" | "take" = "open") => {
      const version = ++generation;
      try {
        const ok = await conversationAccess(identity, action, latest.current.dirty);
        if (disposed || version !== generation) return;
        writer = ok;
        setOwned(ok ? id : "");
        setError("");
        if (!ok) channel.postMessage({ request: true });
      } catch (e) {
        if (!disposed) setError(String(e));
      }
    };
    take.current = () => void check("take");
    const stop = listen("writer-changed", () => void check());
    void stop.then(() => { if (!disposed) void check(); });
    return () => {
      disposed = true;
      publish.current = () => {};
      channel.close();
      void stop.then(fn => fn());
      void conversationAccess(identity, "release", false);
    };
  }, [id]);

  useEffect(() => {
    if (key && writable) void conversationAccess(key, "open", dirty);
  }, [id, dirty, writable]);
  useEffect(() => {
    if (!key || !writable) return;
    if (pending.current !== null) return;
    pending.current = window.setTimeout(() => { pending.current = null; publish.current(); }, 80);
  }, [id, writable, snapshot]);
  return { writable, error, take: () => take.current() };
}

export function WriterNotice({ id, access }: { id: string; access: { writable: boolean; error: string; take: () => void } }) {
  if (access.writable) return null;
  return <div id={id} role="status" className="flex items-center justify-between gap-2 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">
    {access.error || "Read-only in this window"}
    <button id={id + "-take"} type="button" onClick={access.take} className="shrink-0 rounded px-2 py-1 text-sky-300 hover:bg-zinc-800">Take over</button>
  </div>;
}
