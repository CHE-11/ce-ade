// Retain offsets into the last published text, never copies of each response.
// A checkpoint resets the window. Never slice a changed or unpublished reply.
export class ReplayWindow {
  private offsets = new Map<number,number>();

  remember(after:number, offset:number) {
    this.offsets.set(after,offset);
    if(this.offsets.size>32)this.offsets.delete(this.offsets.keys().next().value!);
  }

  since(after:number, published:string|undefined) {
    const offset=this.offsets.get(after);
    if(offset===undefined || !published || offset>=published.length || published.length-offset>65536)return;
    return published.slice(offset);
  }
}

// Each delta identifies its exact predecessor.
export type Delta = {kind:"delta";id:string;seq:number;after:number;delta:string;stages?:string[]};
export function appendDelta(row:{text:string;seq:number},event:Delta) {
  if(event.seq<=row.seq) return "stale";
  if(row.seq!==event.after || row.text.length+event.delta.length>262144) return "gap";
  row.text+=event.delta;
  row.seq=event.seq;
  return "ok";
}
