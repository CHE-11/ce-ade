import { useEffect, useState } from "react";
import { useProjects } from "../../lib/stores/projects";
import {
  companionAvailable,
  companionControl as control,
} from "../../lib/git-client";
import type {
  CompanionAction,
  CompanionDetails as Details,
} from "../../../../types/git";
import {
  run,
  stop,
  running,
  status,
  refreshTrust,
  metadataStatus,
} from "../../lib/companion/service";

export function CompanionPanel() {
  return (
    <section id="companion-panel" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <h2 id="companion-title" className="px-3 py-2 text-sm font-medium">Companion</h2>
      <div id="companion-content" className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 text-xs leading-5 [overflow-wrap:anywhere]">
        <CompanionSettings />
      </div>
    </section>
  );
}

function CompanionSettings() {
  const projects = useProjects((s) => s.projects).filter((p) => p.localPath);
  const [paths, allow] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("mobile.paths") || "[]");
    } catch {
      return [];
    }
  });
  const [message, show] = useState(status);
  const [host, set] = useState(localStorage.getItem("mobile.origin") || "");
  const [available, enable] = useState<boolean>();
  const [version, installed] = useState("");
  const [network, detect] = useState("");
  const [qr, showQR] = useState(false);
  const [busy, lock] = useState(false);
  async function install() {
    const info = await control<{ version: string }>("install");
    installed(info.version);
  }
  useEffect(() => {
    let live = true;
    void companionAvailable()
      .then(async (ok) => {
        if (!live) return;
        enable(ok);
        if (!ok) return;
        if (!running()) void install().catch((e) => show(String(e)));
        try {
          const value = await control<string>("network");
          if (live) {
            detect(value);
            set((previous) => previous || value);
          }
        } catch (e) {
          if (live) detect(String(e));
        }
        if (running()) await inspect();
      })
      .catch((e) => show(String(e)));
    const interval = setInterval(() => {
      if (running()) void inspect().catch((e) => show(String(e)));
      else display(undefined);
    }, 4000);
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, []);
  const [details, display] = useState<Details>();
  const [confirmation, confirmOrigin] = useState("");
  async function inspect() {
    const value = await control<Details>("details");
    display(value);
    return value.connected ? "Owner signed in" : "Waiting for sign-in";
  }
  async function change(action: CompanionAction, data: object = {}) {
    await control(action, data);
    confirmOrigin("");
    await inspect();
    return "Access revoked. Sign in again with two registered keys available.";
  }

  function act(fn: () => Promise<unknown>) {
    lock(true);
    void fn()
      .then((v) => show(typeof v === "string" ? v : status))
      .catch((e) => show(String(e)))
      .finally(() => lock(false));
  }
  if (!available)
    return (
      <p id="companion-availability">
        {available === false
          ? "Mobile chat requires Run Dev with Companion or a companion-enabled build."
          : message}
      </p>
    );
  return (
    <section
      id="companion-settings"
      className="space-y-3"
    >
      <h3 id="companion-h3-3" className="text-sm font-semibold">
        Mobile chat
      </h3>
      <p id="companion-p-4">
        Service · {running() ? "Online" : "Off"} · Website ·{" "}
        {(details?.version || version).slice(0, 12) || "Preparing"}
      </p>
      <p id="companion-p-5">Tailscale · {network || "Checking"}</p>
      <label id="companion-label-6" className="block">
        Private HTTPS URL
        <input
          id="companion-input-7"
          className="w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1"
          disabled={running()}
          placeholder="https://desktop.tailnet.ts.net"
          value={host}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <p id="companion-p-8">
        Use Tailscale Serve to forward private HTTPS to 127.0.0.1:41731. Keep
        Funnel off.
      </p>
      <fieldset id="companion-fieldset-9" disabled={busy} className="min-w-0 space-y-2">
        <legend id="companion-legend-10">Shared projects</legend>
        {projects.map((p) => (
          <label
            id={"companion-label-11-" + p.id}
            key={p.id}
            className="flex gap-2"
          >
            <input
              id={"companion-input-12-" + p.id}
              type="checkbox"
              checked={paths.includes(p.path)}
              onChange={(e) => {
                const next = e.target.checked
                  ? [...paths, p.path]
                  : paths.filter((x) => x !== p.path);
                allow(next);
                localStorage.setItem("mobile.paths", JSON.stringify(next));
                if (running())
                  act(async () => {
                    await stop();
                    display(undefined);
                    return "Access changed. Enable again to reconnect.";
                  });
              }}
            />
            {p.name}
          </label>
        ))}
        <button
          id="companion-button-13"
          className="rounded bg-blue-600 px-3 py-2 text-white"
          onClick={() =>
            act(async () => {
              if (running()) {
                await stop();
                display(undefined);
                return "Off";
              }
              const network = await control<string>("network");
              detect(network);
              if (!network.startsWith("https://") || host.trim() !== network)
                throw Error(
                  "Connect Tailscale and use its exact private URL. Reopen the Companion panel to check again.",
                );
              localStorage.setItem("mobile.origin", host.trim());
              await run(
                host.trim(),
                projects.map((p) => p.path).filter((p) => paths.includes(p)),
              );
              if (!running()) throw Error(status);
              return inspect();
            })
          }
        >
          {running() ? "Disable mobile chat" : "Enable mobile chat"}
        </button>
        <p id="companion-p-14" role="status" className="break-all">
          {message}
        </p>
        <div id="companion-div-15" className="flex flex-wrap gap-4">
          <button
            id="companion-button-16"
            onClick={() => act(() => navigator.clipboard.writeText(host))}
          >
            Copy URL
          </button>
          <button
            id="companion-button-17"
            disabled={!details}
            onClick={() => showQR(!qr)}
          >
            {qr ? "Hide" : "Show"} QR code
          </button>
          <button
            id="companion-button-18"
            disabled={!details?.trust}
            onClick={() => act(() => control("pair"))}
          >
            Register security key
          </button>
          <button
            id="companion-button-19"
            disabled={!details}
            onClick={() => act(() => change("revoke"))}
          >
            Revoke access
          </button>
        </div>
        <details id="companion-details-20">
          <summary id="companion-summary-21">Advanced</summary>
          <p id="companion-p-22">
            Trust metadata ·{" "}
            {metadataStatus || details?.expiry || "Refresh to verify"}
          </p>
          <button id="companion-button-23" onClick={() => act(refreshTrust)}>
            Refresh metadata
          </button>
          <button
            id="companion-button-24"
            className="ml-4"
            disabled={running()}
            onClick={() => act(install)}
          >
            Repair website
          </button>
        </details>
      </fieldset>
      {details && (
        <div id="companion-div-25" className="space-y-2">
          <p id="companion-p-26">{details.origin}</p>
          {qr && (
            <img
              id="companion-img-27"
              width={160}
              height={160}
              alt="Open this private desktop address"
              src={
                "data:image/svg+xml;charset=utf-8," +
                encodeURIComponent(details.qr)
              }
            />
          )}
          <p id="companion-p-28">
            {details.trust
              ? "Hardware policy loaded"
              : "Refresh metadata before enrolling both physical keys."}
          </p>
          <p id="companion-p-29">
            {details.connected
              ? "One authenticated session"
              : "No authenticated session"}
          </p>
          <p id="companion-p-30">
            Last request · {details.idle ?? "—"} seconds ago · Notifications ·{" "}
            {details.notifications?.events?.length ? "On" : "Off"}
          </p>
          <p id="companion-p-31">
            Primary key · {details.keys[0] ? "Registered" : "Missing"} · Backup
            · {details.keys[1] ? "Registered" : "Missing"}
          </p>
          {details.keys.map((id) => (
            <div id={"companion-div-32-" + id} key={id}>
              <code id={"companion-code-33-" + id}>{id}</code>{" "}
              <button
                id={"companion-button-34-" + id}
                type="button"
                onClick={() => {
                  if (
                    window.confirm(
                      "Remove credential " +
                        id +
                        " and sign out the phone? Sign-in requires a replacement key.",
                    )
                  )
                    act(() => change("removeKey", { id }));
                }}
              >
                Remove key
              </button>
            </div>
          ))}
          <button
            id="companion-test-notification"
            onClick={() =>
              act(async () => {
                await control("testPush");
                return "Notification queued";
              })
            }
          >
            Test notification
          </button>
          <details id="companion-details-35">
            <summary id="companion-summary-36">Local recovery</summary>
            <p id="companion-p-37">
              Reset both credentials only if you have lost access. Enter the
              exact active origin to confirm. This will sign out the phone.
            </p>
            <input
              id="companion-input-38"
              className="w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1"
              aria-label="Confirm recovery origin"
              value={confirmation}
              onChange={(e) => confirmOrigin(e.target.value)}
            />
            <button
              id="companion-button-39"
              type="button"
              disabled={confirmation !== details.origin}
              onClick={() => act(() => change("recover", { confirmation }))}
            >
              Reset all keys
            </button>
          </details>
          <details id="companion-details-40">
            <summary id="companion-summary-41">
              Recent desktop audit events
            </summary>
            {details.audit.map((line, i) => (
              <p id={"companion-p-42-" + i} key={i}>
                {line}
              </p>
            ))}
          </details>
        </div>
      )}
    </section>
  );
}
