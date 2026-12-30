const interval = 5 * 60_000;
const lastReload = "companion.update.at";

// iOS can bring back the same Home Screen document across multiple deployments.
export function watchBuild(build: string, approve: () => Promise<boolean>) {
  let stopped = false;
  let request: AbortController | undefined;

  async function check() {
    if (document.hidden) {
      request?.abort();
      return;
    }
    if (stopped || (request && !request.signal.aborted)) return;
    const controller = new AbortController();
    request = controller;
    try {
      // A rolling deployment can briefly serve different builds on consecutive requests.
      const previous = sessionStorage.getItem(lastReload);
      if (previous && Date.now() - Number(previous) < 60_000) return;
      const timeout = setTimeout(() => controller.abort(), 10_000);
      const response = await fetch("/healthz", { cache: "no-store", signal: controller.signal })
        .finally(() => clearTimeout(timeout));
      const latest = response.headers.get("X-Companion-Build");
      if (!response.ok || !latest || latest === build || controller.signal.aborted || document.hidden) return;
      if (!await approve() || controller.signal.aborted || document.hidden) return;
      sessionStorage.setItem(lastReload, String(Date.now()));
      location.reload();
    } catch {
      // Offline, suspended or storage unavailable. Keep the current session usable.
    } finally {
      if (request === controller) request = undefined;
    }
  }

  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  window.addEventListener("online", check);
  const timer = setInterval(check, interval);
  void check();
  return () => {
    stopped = true;
    request?.abort();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("pageshow", check);
    window.removeEventListener("online", check);
  };
}
