import {createInterface} from "node:readline";
import {nativeFileSession} from "./paseo-file-tools.mjs";

// One private pipe pair per turn. Neither stream is shared with diagnostics.
export async function openFileChannel(input, output, start, cwd) {
  const lines = createInterface({input, crlfDelay:Infinity});
  const iterator = lines[Symbol.asyncIterator]();
  let busy = false, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    lines.close();
    output.end();
  };
  async function receive() {
    const line = await iterator.next();
    if (closed || line.done || Buffer.byteLength(line.value) > 512 * 1024)
      throw Error("File channel unavailable");
    return JSON.parse(line.value);
  }
  try {
    const {session,turnId} = await receive();
    const tools = nativeFileSession(start,cwd,{session,turnId,async exchange(frame,signal) {
      if (closed || busy || signal.aborted) throw Error("File channel unavailable");
      busy = true;
      signal.addEventListener("abort",close,{once:true});
      try {
        output.write(JSON.stringify(frame)+"\n");
        const reply = await receive();
        if (reply.session !== session || reply.turnId !== turnId || reply.callId !== frame.callId)
          throw Error("File reply mismatch");
        return reply.text;
      } catch (error) {
        close();
        throw error;
      } finally {
        signal.removeEventListener("abort",close);
        busy = false;
      }
    }});
    let sequence = 0;
    return {tools,async delta({text}) {
      if (busy || closed || typeof text !== "string" || Buffer.byteLength(text) > 65536)
        throw Error("File channel unavailable");
      busy = true;
      try {
        output.write(JSON.stringify({session,turnId,sequence:++sequence,delta:text})+"\n");
        const reply = await receive();
        if (reply.session !== session || reply.turnId !== turnId || reply.sequence !== sequence)
          throw Error("Stream acknowledgement mismatch");
      } catch (error) {
        close();
        throw error;
      } finally {
        busy = false;
      }
    },finish(params) {
      tools.finish(params);
      if (closed || busy) throw Error("File channel unavailable");
      output.write('{"finished":true}\n');
      close();
    },close() { tools.revoke(); close(); }};
  } catch (error) {
    close();
    throw error;
  }
}
