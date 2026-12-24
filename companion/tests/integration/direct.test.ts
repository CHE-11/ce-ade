import { expect, it, vi } from "vitest";
import { directMobile } from "../../src/lib/direct";

it("direct receipts never resend and resume locks on revocation", async () => {
  const send=vi.fn();
  let socket:Socket | undefined;
  class Socket {
    readyState=1;
    send=send;
    constructor(){socket=this;}
    onmessage?: (e:{data:string})=>void;
    onclose?:()=>void;
    close(){}
  }
  const doc=new EventTarget();
  vi.stubGlobal("document",doc);
  vi.stubGlobal("window",new EventTarget());
  vi.stubGlobal("location",{host:"phone.test"});
  vi.stubGlobal("WebSocket",Socket);
  vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(Response.json({paired:true})).mockResolvedValueOnce(Response.json({paired:false})));
  const update=vi.fn(), revoked=vi.fn();
  const session=directMobile(update,revoked);
  try {
    await vi.waitFor(()=>expect(socket).toBeDefined());
    socket!.onmessage?.({data:JSON.stringify({type:"ready",device:"phone"})});
    socket!.onmessage?.({data:JSON.stringify({type:"snapshot",thread:"t",chat:{messages:[]}})});
    const submit=await session.client.prepare({device:"Desktop",thread:"t"},"hello");
    await submit();await submit();
    expect(send).toHaveBeenCalledOnce();
    socket!.onclose?.();
    expect(update.mock.calls.at(-1)?.[0].commands[0].status).toBe("uncertain");
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(()=>expect(revoked).toHaveBeenCalledOnce());
    socket!.onmessage?.({data:JSON.stringify({type:"ready",device:"phone"})});
    expect(update.mock.calls.at(-1)?.[0].online).toBe(false);
  }finally{session.stop();vi.unstubAllGlobals();}
});
