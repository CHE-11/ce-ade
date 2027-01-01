import { createHash, generateKeyPairSync, sign } from "node:crypto";

export function device() {
  const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ml = generateKeyPairSync("ml-dsa-65");
  const der = ec.publicKey.export({ type: "spki", format: "der" });
  const publicKey = der.toString("base64");
  const pq = ml.publicKey.export({ type: "spki", format: "der" }).subarray(-1952).toString("base64");
  const id = createHash("sha256").update("ce-ade-v5:id:" + publicKey + ":" + pq).digest("hex");
  return { ec, ml, id, publicKey, pq, key: der.subarray(-65).toString("base64") };
}

export function registration({ ec, ml, id, publicKey, pq, key }, sid) {
  const message = Buffer.from("ce-ade-v5:register:" + sid + ":" + id + ":" + key);
  return { type: "register", publicKey, key, pq,
    signature: sign("sha256", message, { key: ec.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64"),
    pqSignature: sign(null, message, ml.privateKey).toString("base64") };
}
