import { useSyncExternalStore } from "react";

const PROBE_URL = "https://connectivitycheck.gstatic.com/generate_204";
const PROBE_MS = 15_000;
const TIMEOUT_MS = 4_000;

export type OnlineState = {
  online: boolean;
  checking: boolean;
};

let snapshot: OnlineState = {
  online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
  checking: false,
};

let generation = 0;
let inFlight: Promise<boolean> | null = null;
let started = false;
const storeListeners = new Set<() => void>();
const transitionListeners = new Set<(online: boolean) => void>();

function notifyStore() {
  for (const listener of storeListeners) {
    listener();
  }
}

function updateSnapshot(next: Partial<OnlineState>) {
  const online = next.online ?? snapshot.online;
  const checking = next.checking ?? snapshot.checking;
  if (online === snapshot.online && checking === snapshot.checking) {
    return;
  }
  const changedOnline = online !== snapshot.online;
  snapshot = { online, checking };
  notifyStore();
  if (changedOnline) {
    for (const listener of transitionListeners) {
      listener(online);
    }
  }
}

async function canReachInternet() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return false;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    await fetch(PROBE_URL, {
      method: "GET",
      cache: "no-store",
      mode: "no-cors",
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function markOffline() {
  generation += 1;
  updateSnapshot({ online: false, checking: false });
}

function ensureStarted() {
  if (started || typeof window === "undefined") {
    return;
  }
  started = true;
  void checkOnline();
  window.setInterval(() => {
    void checkOnline();
  }, PROBE_MS);
  window.addEventListener("offline", markOffline);
  window.addEventListener("online", () => {
    void checkOnline();
  });
  window.addEventListener("focus", () => {
    void checkOnline();
  });
}

export function isOnline(): boolean {
  ensureStarted();
  return snapshot.online;
}

export function checkOnline(): Promise<boolean> {
  ensureStarted();
  if (inFlight) {
    return inFlight;
  }
  const id = ++generation;
  updateSnapshot({ checking: true });
  const run = canReachInternet()
    .then((next) => {
      if (id === generation) {
        updateSnapshot({ online: next, checking: false });
      } else {
        updateSnapshot({ checking: false });
      }
      return id === generation ? next : snapshot.online;
    })
    .finally(() => {
      if (inFlight === run) {
        inFlight = null;
      }
      updateSnapshot({ checking: false });
    });
  inFlight = run;
  return run;
}

export function subscribeOnline(listener: (online: boolean) => void): () => void {
  ensureStarted();
  transitionListeners.add(listener);
  return () => {
    transitionListeners.delete(listener);
  };
}

function subscribeStore(listener: () => void): () => void {
  ensureStarted();
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function getSnapshot(): OnlineState {
  ensureStarted();
  return snapshot;
}

function getOnlineSnapshot(): boolean {
  ensureStarted();
  return snapshot.online;
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribeStore, getOnlineSnapshot, () => true);
}

export function useOnlineState(): OnlineState {
  return useSyncExternalStore(subscribeStore, getSnapshot, () => ({ online: true, checking: false }));
}

ensureStarted();
