import { invoke as nativeInvoke } from "@tauri-apps/api/core";
import { profiling, sample } from "./profiler";

// Measure the round trip, including the WebView queue. Do not stringify
// objects to estimate payload size: that would repeat serialization work.
export const invoke: typeof nativeInvoke = profiling
  ? function measured<T>(...args: Parameters<typeof nativeInvoke>) {
      const start = performance.now();
      return nativeInvoke<T>(...args).finally(() => sample("ipc." + args[0], start));
    }
  : nativeInvoke;
