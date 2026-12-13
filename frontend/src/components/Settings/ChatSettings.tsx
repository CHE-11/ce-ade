import { memo } from "react";
import { cn } from "@/lib/cn";
import type { ChatSendKey, ChatSettings as ChatSettingsData } from "../../../../types/git";
import { ChangedMark, useChangedClass } from "./setting-changed";

const SEND_OPTIONS: { id: ChatSendKey; label: string; hint: string }[] = [
  {
    id: "enter",
    label: "Enter to submit",
    hint: "Press Enter to send a message, and Shift+Enter to insert a new line.",
  },
  {
    id: "ctrl-enter",
    label: "Ctrl + Enter to submit",
    hint: "Press Ctrl+Enter (Cmd+Enter on macOS) to send a message, and Enter to insert a new line.",
  },
];

type ChatSettingsProps = {
  busy: boolean;
  value: ChatSettingsData;
  error: string | null;
  onChange: (patch: Partial<ChatSettingsData>) => void;
  onOpenAppearanceChat: () => void;
};

export const ChatSettings = memo(function ChatSettings({ busy, value, error, onChange, onOpenAppearanceChat }: ChatSettingsProps) {
  return (
    <form
      id="settings-panel-chat"
      role="tabpanel"
      aria-labelledby="settings-tab-chat"
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event) => event.preventDefault()}
    >
      <p id="chat-settings-intro" className="text-sm leading-5 text-zinc-400">
        Configure how messages are sent and formatted in the agent chat composer. Changes apply immediately and are kept in ce-ade.json.
      </p>

      <section id="chat-settings-sending" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="chat-settings-sending-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          <ChangedMark id="chat-settings-sending" />
          Sending
        </h3>
        <div
          id="chat-settings-send-key"
          className="mt-3 flex flex-col gap-2"
          role="radiogroup"
          aria-labelledby="chat-settings-sending-heading"
        >
          {SEND_OPTIONS.map((option) => {
            const selected = value.sendKey === option.id;
            return (
              <label
                id={`chat-settings-send-key-${option.id}`}
                key={option.id}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2",
                  selected ? "border-sky-500 bg-zinc-800" : "border-zinc-700 bg-zinc-950 hover:bg-zinc-900",
                  busy && "cursor-not-allowed opacity-50",
                )}
              >
                <input
                  id={`chat-settings-send-key-${option.id}-input`}
                  type="radio"
                  name="chat-settings-send-key"
                  value={option.id}
                  checked={selected}
                  disabled={busy}
                  onChange={() => onChange({ sendKey: option.id })}
                  className="mt-0.5 size-4 shrink-0 accent-sky-500"
                />
                <span id={`chat-settings-send-key-${option.id}-copy`} className="min-w-0">
                  <span id={`chat-settings-send-key-${option.id}-label`} className="block text-sm text-zinc-100">
                    {option.label}
                  </span>
                  <span id={`chat-settings-send-key-${option.id}-hint`} className="mt-0.5 block text-xs leading-4 text-zinc-500">
                    {option.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </section>

      <section id="chat-settings-composer" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="chat-settings-composer-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          <ChangedMark id="chat-settings-composer" />
          Composer
        </h3>
        <div className="mt-3 flex flex-col gap-3">
          <label
            id="chat-settings-auto-lists-label"
            htmlFor="chat-settings-auto-lists"
            className={cn("flex cursor-pointer items-start gap-2.5", useChangedClass("chat-settings-auto-lists-label"))}
          >
            <input
              id="chat-settings-auto-lists"
              type="checkbox"
              checked={value.autoLists}
              disabled={busy}
              onChange={(event) => onChange({ autoLists: event.target.checked })}
              className="mt-0.5 size-4 shrink-0 accent-sky-500"
            />
            <span id="chat-settings-auto-lists-copy" className="min-w-0">
              <span id="chat-settings-auto-lists-title" className="block text-sm text-zinc-100">
                Automatically create and continue lists
              </span>
              <span id="chat-settings-auto-lists-hint" className="mt-0.5 block text-xs leading-4 text-zinc-500">
                Typing - , * , 1. , a. , or - [ ]  continues the list when inserting a new line. Press Enter on an empty item to exit, or Tab / Shift+Tab to indent or outdent.
              </span>
            </span>
          </label>

          <label
            id="chat-settings-spell-check-label"
            htmlFor="chat-settings-spell-check"
            className={cn("flex cursor-pointer items-start gap-2.5", useChangedClass("chat-settings-spell-check-label"))}
          >
            <input
              id="chat-settings-spell-check"
              type="checkbox"
              checked={value.spellCheck}
              disabled={busy}
              onChange={(event) => onChange({ spellCheck: event.target.checked })}
              className="mt-0.5 size-4 shrink-0 accent-sky-500"
            />
            <span id="chat-settings-spell-check-copy" className="min-w-0">
              <span id="chat-settings-spell-check-title" className="block text-sm text-zinc-100">
                Check spelling in the chat input
              </span>
              <span id="chat-settings-spell-check-hint" className="mt-0.5 block text-xs leading-4 text-zinc-500">
                Highlight misspelled words while composing messages.
              </span>
            </span>
          </label>
        </div>
      </section>

      <section id="chat-settings-appearance-link" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="chat-settings-appearance-link-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Appearance
        </h3>
        <p id="chat-settings-appearance-link-text" className="mt-2 text-sm text-zinc-400">
          Edit Chat text size, line spacing, message spacing, and column width in{" "}
          <button
            id="chat-settings-open-appearance"
            type="button"
            onClick={onOpenAppearanceChat}
            className="text-sky-400 hover:underline"
          >
            Appearance Settings
          </button>
          .
        </p>
      </section>

      {error ? (
        <p id="chat-settings-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
});
