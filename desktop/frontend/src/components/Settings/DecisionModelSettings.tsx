import { useCallback, useEffect, useState } from "react";
import type { DecisionKeyRequest, DecisionProvider } from "../../../../types/git";
import { decisionModelKey } from "@/lib/git-client";

const button = "rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50";

function ProviderKey({ provider, label }: { provider: DecisionProvider; label: string }) {
  const [saved, setSaved] = useState<boolean>();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<DecisionKeyRequest["action"] | null>("status");
  const [error, setError] = useState("");
  const id = "decision-" + provider;

  const run = useCallback(async (request: DecisionKeyRequest) => {
    setPending(request.action);
    setError("");
    try {
      setSaved(await decisionModelKey(provider, request));
      if (request.action !== "status") setDraft("");
    } catch {
      setError("Could not " + (request.action === "status" ? "check" : request.action) + " the key. Check credential manager access and try again.");
    } finally {
      setPending(null);
    }
  }, [provider]);

  useEffect(() => { void run({ action: "status" }); }, [run]);

  const busy = pending !== null;
  const save = () => {
    if (!busy && draft.trim()) void run({ action: "save", key: draft.trim() });
  };
  return (
    <section id={id} className="flex flex-col gap-2 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id + "-key"} className="text-sm font-medium text-zinc-100">{label}</label>
        <span role="status" className="text-xs text-zinc-400">
          {pending === "status" ? "Checking…" : pending === "save" ? "Saving…" : pending === "remove" ? "Removing…" :
            saved === undefined ? "Status unavailable" : saved ? "Key saved" : "No key saved"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input id={id + "-key"} type="password" autoComplete="off" spellCheck={false}
          aria-label={label + " API key"} placeholder={saved ? "Replace saved key" : "Paste API key"}
          value={draft} disabled={busy || saved === undefined}
          onChange={event => { setDraft(event.target.value); setError(""); }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              save();
            }
          }}
          className="min-w-0 flex-[1_1_14rem] rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none" />
        {saved === undefined && error ?
          <button type="button" className={button} onClick={() => run({ action: "status" })}>Retry</button> :
          <button type="button" className={button} disabled={busy || !draft.trim()} onClick={save}>{saved ? "Replace" : "Save"}</button>}
        {saved && <button type="button" className={button} disabled={busy || !!draft}
          onClick={() => run({ action: "remove" })}>Remove</button>}
      </div>
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </section>
  );
}

export function DecisionModelSettings() {
  return (
    <div id="settings-panel-decision-models" role="tabpanel" aria-labelledby="settings-tab-decision-models"
      className="divide-y divide-zinc-800">
      <ProviderKey provider="jev" label="Jev" />
      <ProviderKey provider="gemini-decisions" label="Google Gemini Decisions" />
    </div>
  );
}
