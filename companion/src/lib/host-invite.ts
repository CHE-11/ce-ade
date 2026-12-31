import { invitation } from "./daemon";

const encode = (s: string) => btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const decode = (s: string) => atob(s.replaceAll("-", "+").replaceAll("_", "/"));

// Keep the 32-byte owner ID, 65-byte public key and 32-byte single-use
// token in the fragment. The QR must pin both keys just like pasted tokens.
export function hostLink(value: string) {
  const { origin, computer, token } = invitation(value);
  const id = computer.owner.match(/../g)!.map(pair => String.fromCharCode(parseInt(pair, 16))).join("");
  return origin + "/#host=" + encode(id + atob(computer.key) + decode(token));
}

export function hostToken(origin: string, hash: string) {
  if (!/^#host=[\w-]{172}$/.test(hash)) throw Error("Invalid workspace invitation.");
  const bytes = decode(hash.slice(6));
  const owner = Array.from(bytes.slice(0, 32), b => b.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  const value = "ce-ade-v1." + encode(JSON.stringify([origin, owner, btoa(bytes.slice(32, 97)), encode(bytes.slice(97))]));
  invitation(value);
  return value;
}
