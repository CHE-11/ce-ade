import type { Link } from "../../../../../companion/src/lib/relay";
import type { ConnectReceived } from "../../../../types/git";

type Connect = (request: Record<string, unknown>) => Promise<unknown>;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Reaches a paired computer through this computer's own daemon, which holds the keys. */
export function daemonLink(connect: Connect, device: string, wait = pause): Link {
  let channel: string | undefined;
  return {
    start(events) {
      let stopped = false;
      async function follow() {
        let seen: number | undefined, connection: number | undefined;
        while (!stopped) {
          try {
            if (!channel) {
              const opened = (await connect({ action: "open", device }) as { channel: string }).channel;
              if (stopped) return void connect({ action: "close", channel: opened }).catch(() => {});
              channel = opened;
              seen = connection = undefined;
            }
            const next = await connect({ action: "receive", channel, seen }) as ConnectReceived;
            if (stopped) return;
            seen = next.revision;
            // Requests that were open on an earlier connection have to be sent again.
            if (connection !== undefined && connection !== next.connection) events.status(next.status, false);
            connection = next.connection;
            if (next.connected) events.status(next.status, true);
            next.packets.forEach(events.packet);
            if (!next.connected) events.status(next.status, false);
            if (next.closed) return;
          } catch (error) {
            if (stopped) return;
            // The daemon was replaced or stopped. It knows nothing about the old channel.
            channel = undefined;
            events.status(error instanceof Error ? error.message : String(error), false);
            await wait(2000);
          }
        }
      }
      void follow();
      return () => {
        stopped = true;
        if (channel) void connect({ action: "close", channel }).catch(() => {});
        channel = undefined;
      };
    },
    async send(packet) {
      if (!channel) throw Error("Reconnect to the computer first.");
      await connect({ action: "send", channel, packet });
    },
  };
}
