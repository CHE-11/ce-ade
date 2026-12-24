import { SettingsSwitch } from "./SettingsSwitch";
import { Combobox } from "@/components/Combobox";
import { BROWSER_ZOOM_STEP, DEFAULT_BROWSER_ZOOM, DEFAULT_DEVTOOLS_ZOOM, MAX_BROWSER_ZOOM, MIN_BROWSER_ZOOM } from "@/lib/browser-address";
import { browserCapabilities, browserDebugPreference } from "@/lib/git-client";
import { memo, useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import type { LinkTarget } from "../../../../types/git";

const OPTIONS: { id: LinkTarget; label: string; hint: string }[] = [
  {
    id: "internal",
    label: "Open links in internal browser",
    hint: "Links open in an editor tab.",
  },
  {
    id: "default",
    label: "Open in default browser",
    hint: "Links open in the browser set for this computer.",
  },
];

type BrowserSettingsProps = {
  zoom: number;
  devtoolsZoom: number;
  onZoomChange: (key: "browserZoom" | "devtoolsZoom", zoom: number) => void;
  busy: boolean;
  value: LinkTarget;
  error: string | null;
  onChange: (value: LinkTarget) => void;
};

const zoomOptions = Array.from({ length: (MAX_BROWSER_ZOOM - MIN_BROWSER_ZOOM) / BROWSER_ZOOM_STEP + 1 },
  (_, index) => MIN_BROWSER_ZOOM + index * BROWSER_ZOOM_STEP);

export const BrowserSettings = memo(function BrowserSettings({ busy, value, error, onChange, zoom, devtoolsZoom, onZoomChange }: BrowserSettingsProps) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState("");
  useEffect(() => {
    void browserCapabilities().then(c => { if (c.supported) setEnabled(c.enabled); }).catch(e => setIssue(String(e)));
  }, []);
  return (
    <form
      id="settings-panel-browser"
      role="tabpanel"
      aria-labelledby="settings-tab-browser"
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event) => event.preventDefault()}
    >
      <p id="browser-settings-intro" className="text-sm leading-5 text-zinc-400">
        This choice applies to links in the terminal, markdown, documentation, and settings. It is kept in ce-ade.json.
      </p>
      <section id="browser-settings-links" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="browser-settings-links-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Links
        </h3>
        <div id="browser-settings-link-target" className="mt-3 flex flex-col gap-2" role="radiogroup" aria-labelledby="browser-settings-links-heading">
          {OPTIONS.map((option) => {
            const selected = value === option.id;
            return (
              <label
                id={`browser-settings-link-target-${option.id}`}
                key={option.id}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2",
                  selected ? "border-sky-500 bg-zinc-800" : "border-zinc-700 bg-zinc-950 hover:bg-zinc-900",
                  busy && "cursor-not-allowed opacity-50",
                )}
              >
                <input
                  id={`browser-settings-link-target-${option.id}-input`}
                  type="radio"
                  name="browser-settings-link-target"
                  value={option.id}
                  checked={selected}
                  disabled={busy}
                  onChange={() => onChange(option.id)}
                  className="mt-0.5 size-4 shrink-0 accent-sky-500"
                />
                <span id={`browser-settings-link-target-${option.id}-copy`} className="min-w-0">
                  <span id={`browser-settings-link-target-${option.id}-label`} className="block text-sm text-zinc-100">
                    {option.label}
                  </span>
                  <span id={`browser-settings-link-target-${option.id}-hint`} className="mt-0.5 block text-xs leading-4 text-zinc-500">
                    {option.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </section>
      <section id="browser-settings-zoom" className="flex flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
        {([
          ["browserZoom", "browser-settings-zoom", "Default page zoom", zoom, DEFAULT_BROWSER_ZOOM],
          ["devtoolsZoom", "browser-settings-devtools-zoom", "Default DevTools zoom", devtoolsZoom, DEFAULT_DEVTOOLS_ZOOM],
        ] as const).map(([key, id, label, current, fallback]) => (
          <div id={id+"-row"} key={key} className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={id+"-heading"} className="text-sm font-medium text-zinc-100">{label}</h3>
            <Combobox id={id+"-value"} aria-labelledby={id+"-heading"} className="w-32" disabled={busy}
              searchable={false} value={current} onValueChange={value => onZoomChange(key, Number(value))}>
              {zoomOptions.map(percent => (
                <option id={id+"-"+percent} key={percent} value={percent}>
                  {percent === fallback ? `${percent}% (default)` : `${percent}%`}
                </option>
              ))}
            </Combobox>
          </div>
        ))}
        <p id="browser-settings-zoom-hint" className="text-xs leading-4 text-zinc-400">
          Click the zoom percentage on the page or in embedded DevTools to restore its default.
        </p>
      </section>
      {error ? (
        <p id="browser-settings-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
      {enabled !== null && (
        <section id="settings-browser-debug" className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs text-zinc-400">
          <h3 id="settings-browser-debug-heading" className="mb-2 font-semibold text-zinc-200">Embedded developer tools</h3>
          <p id="settings-browser-debug-warning" className="mb-2 leading-5">
            With DevTools on, new tabs use a separate profile with its own logins and cookies. A local debugging port lets other apps on this computer inspect every page in that profile.
          </p>
          <p id="settings-browser-debug-reopen" className="mb-2 leading-5">
            After changing this setting, close all browser tabs, then reopen them. When you turn DevTools off, debugging stays active until you close the last tab in that profile.
          </p>
          <label id="settings-browser-debug-label" className="flex items-center gap-2 text-zinc-200">
            <SettingsSwitch id="settings-browser-debug-enabled" checked={enabled} disabled={saving || busy}
              aria-describedby="settings-browser-debug-warning settings-browser-debug-reopen" onChange={event => {
                setSaving(true);
                setIssue("");
                void browserDebugPreference(event.target.checked).then(setEnabled).catch(e => setIssue(String(e))).finally(() => setSaving(false));
              }} />
            Dock DevTools beside the page on this computer
          </label>
        </section>
      )}
      {issue && <p id="settings-browser-debug-error" role="alert" className="text-xs text-red-300">{issue}</p>}
    </form>
  );
});
