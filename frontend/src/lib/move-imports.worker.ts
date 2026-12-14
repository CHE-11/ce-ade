import { planImportUpdates, type MoveRequest } from "./move-imports";

self.onmessage = (event: MessageEvent<MoveRequest>) => {
  self.postMessage(planImportUpdates(event.data));
};
