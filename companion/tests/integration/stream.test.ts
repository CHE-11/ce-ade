import { afterEach, expect, it, vi } from "vitest";
import { watch, Locked, type Snapshot } from "../../src/lib/api";
import { demo } from "../../src/lib/demo";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("resynchronizes on resume, rejects late events and locks on revocation", async () => {
  const doc = new EventTarget();
  const streams: Stream[] = [];
  class Stream {
    closed = false;
    onmessage?: (event: { data: string }) => void;
    constructor() {
      streams.push(this);
    }
    close() {
      this.closed = true;
    }
    send(sequence: number) {
      this.onmessage?.({ data: JSON.stringify({ ...demo(), sequence }) });
    }
  }
  const snapshot = demo();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(Response.json({ ...snapshot, sequence: 4 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 })),
  );
  const received: Snapshot[] = [];
  const fail = vi.fn();
  const stop = watch((s) => received.push(s), fail);
  await vi.waitFor(() => expect(streams).toHaveLength(1));
  streams[0].send(4);
  streams[0].send(2);
  expect(received.at(-1)?.sequence).toBe(4);
  doc.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(streams).toHaveLength(2));
  expect(streams[0].closed).toBe(true);
  streams[0].send(8);
  expect(received.at(-1)?.sequence).toBe(4);
  expect(received.length).toBe(4);
  doc.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(fail).toHaveBeenCalledWith(expect.any(Locked)));
  expect(streams[1].closed).toBe(true);
  streams[1].send(99);
  expect(received.at(-1)?.sequence).toBe(4);
  stop();
});
