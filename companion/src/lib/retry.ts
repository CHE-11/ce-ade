import { prepareCommand } from "./api";

async function fingerprint(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// A tab can recover a receipt across reloads without persisting the command.
export async function reserveCommand(
  scope: string,
  path: string,
  body: object,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = sessionStorage,
) {
  const slot = "ce-ade:receipt:" + (await fingerprint(scope));
  const digest = await fingerprint(JSON.stringify([path, body]));
  const raw = storage.getItem(slot);
  const prior = raw ? JSON.parse(raw) : undefined;
  if (prior && (prior.digest !== digest || typeof prior.key !== "string"))
    throw Error(
      "A different response is pending. Check the desktop before deciding again.",
    );
  const ticket = prepareCommand(path, body, prior?.key);
  const record = JSON.stringify({ key: ticket.key, digest });
  storage.setItem(slot, record);
  return {
    ticket,
    release() {
      if (storage.getItem(slot) === record) storage.removeItem(slot);
    },
  };
}
