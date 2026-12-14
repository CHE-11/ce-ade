import { useEffect, useRef } from "react";

type ModelGroupToggleProps = {
  id: string;
  checked: boolean;
  indeterminate: boolean;
  disabled?: boolean;
  label: string;
  onChange: (shown: boolean) => void;
};

/** A group checkbox. Mixed visibility is indeterminate; checking shows every model in the group. */
export function ModelGroupToggle({ id, checked, indeterminate, disabled, label, onChange }: ModelGroupToggleProps) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <input
      id={id}
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      title={checked ? "Shown" : indeterminate ? "Some models shown" : "Hidden"}
      onChange={(event) => onChange(event.target.checked)}
      className="size-3.5 shrink-0 accent-sky-500"
    />
  );
}
