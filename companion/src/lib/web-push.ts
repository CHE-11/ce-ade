// Build the Web Push request on the desktop. The relay forwards opaque records.
export type Subscription = { endpoint: string; keys: { auth: string; p256dh: string } };
export type Sender = { sign: CryptoKey; publicKey: string };
const utf = new TextEncoder();
const bytes = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
export const base64url = (data: Uint8Array) => btoa(String.fromCharCode(...data))
  .replaceAll("/", "_").replaceAll("+", "-").replace(/=+$/, "");

export function validSubscription(value: Subscription) {
  return typeof value?.endpoint === "string" && value.endpoint.length < 4096 &&
    value.endpoint.startsWith("https://") && typeof value.keys?.auth === "string" &&
    /^[\w-]{22}$/.test(value.keys.auth) && typeof value.keys.p256dh === "string" &&
    /^B[\w-]{86}$/.test(value.keys.p256dh);
}

async function derive(secret: ArrayBuffer, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info}, key, length);
}

export async function pushRequest(sender: Sender, sub: Subscription, event: string, origin: string, id: string, chat?: string, badge?: number) {
  const {endpoint, keys} = sub;
  const jwt = [ {typ:"JWT",alg:"ES256"}, {
    aud:new URL(endpoint).origin, exp:Math.floor(Date.now()/1000)+3600, sub:origin+"/",
  } ].map(part => base64url(utf.encode(JSON.stringify(part)))).join(".");
  const signature = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"}, sender.sign, utf.encode(jwt));
  const authorization = "vapid t="+jwt+"."+base64url(new Uint8Array(signature))+", k="+sender.publicKey;

  // RFC 8291 section 3.4, single final aes128gcm record (RFC 8188).
  const curve = {name:"ECDH",namedCurve:"P-256"};
  const ephemeral = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
  const ua = bytes(keys.p256dh);
  const peer = await crypto.subtle.importKey("raw", ua, curve, false, []);
  const shared = await crypto.subtle.deriveBits({name:"ECDH",public:peer}, ephemeral.privateKey, 256);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const info = new Uint8Array([...utf.encode("WebPush: info\0"), ...ua, ...pub]);
  const ikm = await derive(shared, bytes(keys.auth), info, 256);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await derive(ikm, salt, utf.encode("Content-Encoding: aes128gcm\0"), 128);
  const iv = await derive(ikm, salt, utf.encode("Content-Encoding: nonce\0"), 96);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const payload = utf.encode(JSON.stringify({event,id,chat,badge})+"\x02");
  const cipher = await crypto.subtle.encrypt({name:"AES-GCM",iv}, key, payload);
  const body = base64url(new Uint8Array([...salt,0,0,16,0,pub.length,...pub,...new Uint8Array(cipher)]));
  return {endpoint, authorization, body};
}
