import { version } from "../release.json";

const interval = 5 * 60_000;
const lastReload = "companion.update.at";

export type UpdateState = {
  status: "checking" | "ready" | "error";
  available?: { build: string; version: string | null };
  olderVersion?: string;
};

function mayAutoReload() {
  try {
    // Rolling deployments can serve different builds on consecutive requests.
    const previous = sessionStorage.getItem(lastReload);
    return !previous || Date.now() - Number(previous) >= 60_000;
  } catch {
    return false;
  }
}

// iOS can bring back the same Home Screen document across multiple deployments.
export function watchBuild(build: string, approve: (manual: boolean) => Promise<boolean>,
  publish: (state: UpdateState) => void = () => {}) {
  let stopped = false;
  let request: AbortController | undefined;
  let available: UpdateState["available"];

  async function check(mode: "auto" | "manual" | "apply") {
    if (document.hidden) {
      request?.abort();
      return;
    }
    if (stopped || (request && !request.signal.aborted)) return;
    const controller = new AbortController();
    request = controller;
    publish({ status: "checking", available });
    try {
      const timeout = setTimeout(() => controller.abort(), 10_000);
      const response = await fetch("/build.json", { cache: "no-store", signal: controller.signal })
        .finally(() => clearTimeout(timeout));
      if (controller.signal.aborted || document.hidden) return;
      if (!response.ok || response.redirected) throw Error("Missing build");
      const { build: latest, version: remote = null } = await response.json();
      if (controller.signal.aborted || document.hidden) return;
      if (typeof latest !== "string" || !latest || (remote !== null && typeof remote !== "string")) throw Error("Invalid build");
      if (remote && remote.localeCompare(version, "en", { numeric: true }) < 0) {
        available = undefined;
        publish({ status: "ready", olderVersion: remote });
        return;
      }
      const target = available?.build;
      available = latest === build ? undefined : { build: latest, version: remote };
      publish({ status: "ready", available });
      if (!available || mode === "manual") return;
      // Revalidate an explicit reload, including after an offline interval.
      if (mode === "apply" && target !== latest) return;
      if (mode === "auto" && !mayAutoReload()) return;
      if (!await approve(mode === "apply") || controller.signal.aborted || document.hidden) return;
      try { sessionStorage.setItem(lastReload, String(Date.now())); }
      catch { if (mode === "auto") return; }
      location.reload();
    } catch {
      if (request === controller && !stopped && !document.hidden) publish({ status: "error", available });
    } finally {
      if (request === controller) request = undefined;
    }
  }

  const refresh = () => void check("auto");
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pageshow", refresh);
  window.addEventListener("focus", refresh);
  window.addEventListener("online", refresh);
  const timer = setInterval(refresh, interval);
  refresh();
  return {
    check: () => check("manual"),
    apply: () => check("apply"),
    stop() {
      stopped = true;
      request?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    },
  };
}
