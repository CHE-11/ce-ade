export const version = 2;
export const endpoint = "/api/v2/relay";
export const maxFrame = 2_100_000;
export const hex = /^[a-f0-9]{64}$/;
export const namePattern = /^[A-Za-z0-9_-]{1,64}$/;
export type Role = "desktop" | "mobile";
export type Peer = {device:string; session:string};
export type Frame = {
  type:"snapshot"|"update"|"command"|"ack";
  from:string; to:string; thread:string; id:string; body:string;
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function validFrame(f: Frame, role:Role) {
  return f && (role==="mobile" ? f.type==="command" : ["snapshot","update","ack"].includes(f.type))
    && [f.from,f.to,f.thread,f.id].every(s=>typeof s==="string" && uuid.test(s))
    && typeof f.body==="string" && f.body.length<=2_000_000 && /^[A-Za-z0-9+/=]{40,}$/.test(f.body);
}
export function context(f:Omit<Frame,"body">) {
  return new TextEncoder().encode(JSON.stringify([version,f.type,f.from,f.to,f.thread,f.id]));
}
