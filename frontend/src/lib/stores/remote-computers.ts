import { create } from "zustand";
import { Workspaces } from "../remote/workspaces";
import { relayClient, type Identity, type TestTransport } from "../../../../companion/src/lib/relay";
import { computerFiles } from "../git-client";
import { remoteAttachmentContext } from "../agent-context";
import type { ComposerTransfer } from "../composer-transfer";
import { Exchange, type Device } from "../remote/exchange";
import { showToast } from "./toasts";

type Draft = { text: string; paths: string[]; includeProject: boolean; pending?: boolean };
type State = {
  version: number; hasDevices: boolean;
  targets: Record<string, string>; drafts: Record<string, Draft>;
};
const targetStorage = "connected-chat-targets.v2";
function restoredTargets(): Record<string,string> {
  try {
    const saved = JSON.parse(localStorage.getItem(targetStorage) ?? "{}");
    return Object.fromEntries(Object.entries(saved).filter((entry):entry is [string,string]=>
      typeof entry[1]==="string" && entry[0].startsWith("[")));
  } catch {return {};}
}
export const useComputers = create<State>(() => ({ version: 0, hasDevices: false, targets: restoredTargets(), drafts: {} }));
function changed() {
  useComputers.setState(s => ({ version: s.version + 1, hasDevices: !!exchange.devices.length }));
}
export const exchange = new Exchange(computerFiles, localStorage, changed, message => showToast(message));
export const workspaces = new Workspaces(exchange,localStorage,computerFiles.workspace);
exchange.workspaces=workspaces;
export const emptyDraft: Draft = { text: "", paths: [], includeProject: false };
export function setRemoteDraft(key: string, draft: Draft) {
  useComputers.setState(s => ({ drafts: { ...s.drafts, [key]: draft } }));
}
export async function trackSubmission(key: string, draft: Draft, accepted: Promise<boolean>) {
  const pending = { ...draft, pending: true };
  setRemoteDraft(key, pending);
  const ok = await accepted;
  const current = useComputers.getState().drafts[key];
  if (current) setRemoteDraft(key, ok && pending === current ? { ...emptyDraft } : { ...current, pending: false });
}

type SyncIntent = "clone" | "pull" | "status" | "fresh";
const pendingSync = new Map<string, SyncIntent>();
export function requestComputerSync(owner:string, peer:string, mode:SyncIntent) {
  pendingSync.set(connectedDraftKey(owner,peer),mode);
}
export function takeComputerSync(owner:string, peer:string) {
  const key = connectedDraftKey(owner,peer);
  const value = pendingSync.get(key);
  pendingSync.delete(key);
  return value;
}
// Track only pending sends. An edit invalidates its receipt even after a remount
// or if the user types exactly the previous text again.
const pendingDrafts = new Map<string, symbol>();
export function changedConnectedDraft(key: string) {
  pendingDrafts.delete(key);
}
export function sendingConnectedDraft(key: string) {
  const receipt = Symbol();
  pendingDrafts.set(key, receipt);
  return () => pendingDrafts.get(key) === receipt && pendingDrafts.delete(key);
}
export function connectedDraftKey(owner: string, peer: string) {
  return "computer-draft:" + owner + peer;
}
export function selectComputer(owner: string, id: string, project: string, draft?: ComposerTransfer) {
  const key = owner + id;
  if (id && draft && !useComputers.getState().drafts[key]) {
    const { paths, inline, skipped } = remoteAttachmentContext(project, draft.context, draft.media);
    if (skipped) showToast("Chats and browser content stay on this computer.");
    setRemoteDraft(key, { text: [draft.text, ...inline].join("\n\n"), includeProject: false,
      paths });
  }
  const targets = {...useComputers.getState().targets};
  targets[owner]=id;
  useComputers.setState({targets});
  try {localStorage.setItem?.(targetStorage,JSON.stringify(targets));} catch {showToast("Could not save execution computer.");}
}

type Dial = { relay: ReturnType<typeof relayClient>; stop: () => void };
const clients = new Map<string,Dial>();
export let joining: Dial | undefined;
let config: { origin: string; self: Identity; name: string; development?: TestTransport } | undefined;
export function connectComputers(origin: string, self: Identity, name: string, development?: TestTransport) {
  exchange.load("computer.v1." + origin + "." + self.id);
  config = { origin, self, name, development };
  for (const d of exchange.devices) if (d.owner && !d.paused) reconnect(d);
  return stopComputers;
}
export function stopComputers() {
  config = undefined;
  cancelPairing();
  for (const c of clients.values()) c.stop();
  clients.clear();
}
export function cancelPairing() {
  joining?.stop();
  joining = undefined;
  changed();
}
export function reconnect(d: Device) {
  if (!config) throw Error("Start the relay first.");
  clients.get(d.id)?.stop();
  if (d.paused) exchange.update(d,{ paused:false });
  if (!d.owner) return;
  const relay = relayClient({ ...config, computer:d, computers:exchange, update:changed });
  clients.set(d.id,{ relay,stop:relay.start() });
}
export function disconnect(d: Device, revoke = false) {
  clients.get(d.id)?.stop();
  clients.delete(d.id);
  exchange.update(d, { paused:true }, revoke);
}
export function connectionLabel(d: Device) {
  if (exchange.links.has(d.id)) return "Connected";
  if (d.paused) return "Disconnected";
  return clients.get(d.id)?.relay.state.status ?? "Offline";
}
export function joinComputer(code: string) {
  if (!config || !/^[0-9]{9}$/.test(code)) throw Error("Enter the nine digits from the other computer.");
  cancelPairing();
  const relay = relayClient({ ...config, code, computers:exchange, update:changed, remember: pc => {
    const d = exchange.devices.find(row => row.key === pc.key);
    if (d && joining?.relay === relay) {
      clients.set(d.id,joining);
      joining = undefined;
    }
  } });
  joining = { relay,stop:relay.start() };
  changed();
}
