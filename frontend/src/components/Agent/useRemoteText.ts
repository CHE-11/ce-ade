import { useCallback, useSyncExternalStore } from "react";
import type { Item } from "@/lib/remote/exchange";
import { exchange } from "@/lib/stores/remote-computers";

export function useRemoteText(items: Item[]) {
  const subscribe = useCallback((notify: () => void) => exchange.watchText(items, notify), [items]);
  const snapshot = () => exchange.textSnapshot(items);
  useSyncExternalStore(subscribe, snapshot, snapshot);
}
