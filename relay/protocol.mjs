// The frames that the relay passes on. It cannot read what is in them.
export const maxFrame = 2_100_000;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function validFrame(f, role) {
  return f && (role==="mobile" ? f.type==="command" : f.type==="update")
    && [f.from,f.to,f.thread,f.id].every(s=>typeof s==="string" && uuid.test(s))
    && typeof f.body==="string" && f.body.length<=2_000_000 && /^[A-Za-z0-9+/=]{40,}$/.test(f.body);
}
