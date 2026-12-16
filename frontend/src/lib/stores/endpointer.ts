import { create } from "zustand";
import type { Endpoint } from "../Endpointer";

export type EndpointIndex = {
  root: string;
  missing?: boolean;
  message?: string;
  endpoints: Endpoint[];
  frontend?: (path: string) => boolean;
};

export const useEndpointer = create<{ indexes: EndpointIndex[]; loading: boolean; revision: number }>(() => ({
  indexes: [], loading: false, revision: 0,
}));

export function refreshEndpointer() {
  useEndpointer.setState(state => ({ revision: state.revision + 1 }));
}
