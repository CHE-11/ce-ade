import { useId, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";

type Option = {
  value: string;
  label: string;
  detail?: string;
  group?: string;
  disabled?: boolean;
  icon?: ReactNode;
};

// The native dialog supplies focus containment, Escape and return focus even inside a filter sheet.
export function showPanel(panel: HTMLDialogElement, anchor: HTMLElement) {
  panel.style.minWidth = Math.min(anchor.offsetWidth, window.innerWidth - 24) + "px";
  panel.showModal();
  const rect = anchor.getBoundingClientRect();
  panel.style.left =
    Math.max(12, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 12)) + "px";
  panel.style.top =
    Math.max(12, Math.min(rect.bottom + 4, window.innerHeight - panel.offsetHeight - 12)) + "px";
}

export function Combobox({
  label,
  value,
  options,
  onChange,
  allowReselect = false,
  disabled,
  icon,
  fallback,
  details = false,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange: (id: string) => void;
  allowReselect?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  fallback?: string;
  details?: boolean;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const [cursor, move] = useState(value);
  const selected = options.find((o) => o.value === value);
  const visible = options.filter((o) =>
    [o.label, o.detail, o.group].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const enabled = visible.filter((o) => !o.disabled);
  const active = enabled.find((o) => o.value === cursor) ?? enabled[0];
  function highlight(option?: Option) {
    if (!option) return;
    move(option.value);
    requestAnimationFrame(() =>
      document.getElementById(id + "-" + visible.indexOf(option))?.scrollIntoView({ block: "nearest" }),
    );
  }
  function choose(option?: Option) {
    if (!option || option.disabled || disabled) return;
    dialog.current?.close();
    if (option.value !== value || allowReselect) onChange(option.value);
  }
  function launch(button: HTMLButtonElement, initial = "") {
    search(initial);
    setOpen(true);
    showPanel(dialog.current!, button);
    dialog.current?.querySelector("input")?.focus({ preventScroll: true });
    highlight(selected);
  }
  return (
    <div className="combo">
      <button
        type="button"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id + "-panel"}
        aria-haspopup="dialog"
        disabled={disabled || !options.length}
        className="pick"
        title={[selected?.label ?? fallback, selected?.detail].filter(Boolean).join(" · ")}
        onClick={(e) => launch(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          if (["ArrowDown", "ArrowUp"].includes(e.key) || (e.key.length === 1 && e.key !== " ")) {
            e.preventDefault();
            launch(e.currentTarget, e.key.length === 1 ? e.key : "");
          }
        }}
      >
        {selected?.icon ?? icon}
        <span>
          {selected?.label ?? fallback ?? "Choose " + label.toLowerCase()}
          {details && selected?.detail && <small>{selected.detail}</small>}
        </span>
        <ChevronDown size={15} />
      </button>
      <dialog
        id={id + "-panel"}
        ref={dialog}
        aria-label={label}
        className="pickerPanel"
        onClose={() => {
          setOpen(false);
          search("");
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <div>
          <input
            role="combobox"
            aria-label={"Search " + label}
            aria-controls={id}
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={active ? id + "-" + visible.indexOf(active) : undefined}
            placeholder={"Find " + label.toLowerCase()}
            value={query}
            autoComplete="off"
            onChange={(e) => {
              search(e.target.value);
              move("\0");
              if (dialog.current) dialog.current.scrollTop = 0;
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                choose(active);
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                highlight(
                  enabled[
                    (enabled.indexOf(active) + (e.key === "ArrowDown" ? 1 : -1) + enabled.length) %
                      enabled.length
                  ],
                );
              }
            }}
          />
          <div id={id} role="listbox" aria-label={label}>
            {visible.map((o, i) => (
              <div key={o.value} role="presentation">
                {o.group && o.group !== visible[i - 1]?.group && <small>{o.group}</small>}
                <div
                  role="option"
                  id={id + "-" + i}
                  aria-disabled={!!o.disabled}
                  aria-selected={o.value === value}
                  data-active={active === o}
                  onClick={() => choose(o)}
                >
                  {o.icon}
                  <span>
                    {o.label}
                    {o.detail && <small>{o.detail}</small>}
                  </span>
                  {value === o.value && <Check size={16} />}
                </div>
              </div>
            ))}
            {!visible.length && <p>No matches</p>}
          </div>
        </div>
      </dialog>
    </div>
  );
}
