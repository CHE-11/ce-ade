import { createHmac, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

// The relay operator issues one credential per public host ID. No shared
// operator secret leaves the relay. Registration still requires the live
// challenge signature from that host, including after a relay restart.
export function issueEnrollment(id, key) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("Expected a ce-ade host ID.");
  if (typeof key !== "string" || key.length < 32) throw Error("Set COMPANION_ENROLLMENT_KEY to a random secret of at least 32 characters.");
  return createHmac("sha256", key).update("ce-ade-v3-host:" + id).digest("base64url");
}

export function enrolled(id, credential, key) {
  if (!key || key.length < 32 || typeof credential !== "string" || !/^[\w-]{43}$/.test(credential)) return false;
  return timingSafeEqual(Buffer.from(credential), Buffer.from(issueEnrollment(id, key)));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(issueEnrollment(process.argv[2], process.env.COMPANION_ENROLLMENT_KEY));
}
