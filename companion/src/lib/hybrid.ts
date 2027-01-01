// Connect v5 Controller. Keep this transcript in sync with connect/wire/hybrid.rs.
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

const utf = new TextEncoder();
const invalid = () => Error("Invalid post-quantum handshake. Update both devices and pair again.");
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const bytes = (text: string, length: number) => {
  if (typeof text !== "string" || text.length !== 4 * Math.ceil(length / 3)) throw invalid();
  const result = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  if (result.length !== length || base64(result) !== text) throw invalid();
  return result;
};
export const digest = async (text: string) => Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", utf.encode(text))), x => x.toString(16).padStart(2, "0")).join("");

type Native = { kind: "native"; pair: CryptoKeyPair };
type Wrapped = { kind: "wrapped"; key: CryptoKey; iv: Uint8Array<ArrayBuffer>; seed: ArrayBuffer };
export type Signer = Native | Wrapped;

/** Prefer native non-extractable keys. Where Web Crypto lacks ML-DSA, persist only
 * a ciphertext and a non-extractable wrapping key in this site's IndexedDB. */
export async function createSigner(): Promise<Signer> {
  try {
    const pair = await crypto.subtle.generateKey("ML-DSA-65", false, ["sign", "verify"]) as CryptoKeyPair;
    return { kind: "native", pair };
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "NotSupportedError") throw error;
  }
  return createWrappedSigner();
}

export async function createWrappedSigner(): Promise<Wrapped> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = crypto.getRandomValues(new Uint8Array(32));
  try {
    const seed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
    return { kind: "wrapped", key, iv, seed };
  } finally { plain.fill(0); }
}

export function validateSigner(signer: Signer) {
  if (signer?.kind === "native") {
    const key = signer.pair?.privateKey;
    if (key instanceof CryptoKey && key.type === "private" && !key.extractable &&
        key.algorithm.name === "ML-DSA-65" && key.usages.includes("sign")) return;
  } else if (signer?.kind === "wrapped") {
    const key = signer.key;
    if (key instanceof CryptoKey && key.type === "secret" && !key.extractable &&
        key.algorithm.name === "AES-GCM" && (key.algorithm as AesKeyAlgorithm).length === 256 &&
        key.usages.includes("decrypt") && signer.iv.byteLength === 12 && signer.seed.byteLength === 48) return;
  }
  throw Error("Invalid saved signing key. Pair this device again.");
}

async function sign(signer: Signer, prefix: string) {
  validateSigner(signer);
  if (signer.kind === "native") {
    // Web Crypto's ML-DSA raw public format is named raw-public.
    const raw = await crypto.subtle.exportKey("raw-public" as KeyFormat, signer.pair.publicKey);
    if (!(raw instanceof ArrayBuffer) || raw.byteLength !== 1952) throw invalid();
    const pq = base64(new Uint8Array(raw));
    const signature = await crypto.subtle.sign("ML-DSA-65", signer.pair.privateKey, utf.encode(prefix + pq));
    return { pq, pqSignature: base64(new Uint8Array(signature)) };
  }
  const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: signer.iv }, signer.key, signer.seed));
  try {
    const keys = ml_dsa65.keygen(seed);
    try {
      const pq = base64(keys.publicKey);
      return { pq, pqSignature: base64(ml_dsa65.sign(utf.encode(prefix + pq), keys.secretKey)) };
    } finally { keys.secretKey.fill(0); }
  } finally { seed.fill(0); }
}

export type Offer = { owner: string; ephemeral: string; kem: string; pq: string; publicKey: string;
  signature: string; pqSignature: string; commit: string };

export async function answer(data: Offer, host: { owner: string; key: string; sid: string },
    self: { key: string; signer: Signer }, sid: string, nonce: string) {
  const { owner, publicKey, pq, commit, ephemeral, kem } = data;
  if (owner !== host.owner || !/^[a-f0-9]{64}$/.test(commit) || nonce.length !== 72 ||
      await digest("ce-ade-v5:id:" + publicKey + ":" + pq) !== owner) throw invalid();
  const offer = ["ce-ade-v5", "offer", owner, host.key, self.key, host.sid, sid, nonce.slice(0, 36), commit, ephemeral, kem].join(":");
  const ec = await crypto.subtle.importKey("spki", bytes(publicKey, 91), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ec, bytes(data.signature, 64), utf.encode(offer)) ||
      !ml_dsa65.verify(bytes(data.pqSignature, 3309), utf.encode(offer), bytes(pq, 1952))) throw invalid();
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const key = base64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(bytes(kem, 1184));
  try {
    const ciphertext = base64(cipherText);
    const prefix = ["ce-ade-v5", "answer", await digest(offer), nonce, key, ciphertext, ""].join(":");
    const signed = await sign(self.signer, prefix);
    const transcript = await digest(prefix + signed.pq);
    const secret = await trafficKeys(pair.privateKey, ephemeral, transcript, self.key, host.key, sharedSecret);
    return { hello: { ephemeral: key, ciphertext, ...signed }, transcript, keys: secret };
  } finally { sharedSecret.fill(0); }
}

export async function trafficKeys(box: CryptoKey, remote: string, phase: string, own: string, peer: string, pq?: Uint8Array) {
  if (phase === "handshake" ? pq !== undefined : pq?.length !== 32) throw invalid();
  const publicKey = await crypto.subtle.importKey("raw", bytes(remote, 65), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, box, 256));
  const input = new Uint8Array(pq ? 64 : 32);
  input.set(bits);
  bits.fill(0);
  if (pq) input.set(pq, 32);
  try {
    const base = await crypto.subtle.importKey("raw", input, "HKDF", false, ["deriveKey"]);
    const derive = (from: string, to: string, use: KeyUsage) => crypto.subtle.deriveKey({
      name: "HKDF", hash: "SHA-256", salt: utf.encode(phase), info: utf.encode("ce-ade-v5:" + from + ":" + to),
    }, base, { name: "AES-GCM", length: 256 }, false, [use]);
    return { outgoing: await derive(own, peer, "encrypt"), incoming: await derive(peer, own, "decrypt") };
  } finally { input.fill(0); }
}
