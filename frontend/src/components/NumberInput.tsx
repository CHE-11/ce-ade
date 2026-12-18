import { useState, type InputHTMLAttributes } from "react";

type NumberInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "type" | "value" | "defaultValue" | "min" | "max" | "onChange"> & {
  id: string;
  value: number;
  min?: number;
  max?: number;
  /** Used on blur when the field is left blank. Without it the field goes back to the last value. */
  fallback?: number;
  commitOnBlur?: boolean;
  onChange: (value: number) => void;
};

function parse(text: string) {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * A number field the user can clear while typing. It keeps the typed text as a draft, reports
 * numbers inside min and max as they are typed, and clamps or restores the value on blur.
 */
export function NumberInput({ id, value, min, max, fallback, commitOnBlur = false, onChange, onBlur, onKeyDown, ...props }: NumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const inRange = (next: number) => (min === undefined || next >= min) && (max === undefined || next <= max);
  const clamp = (next: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));

  const commit = () => {
    if (draft === null) return;
    const parsed = parse(draft);
    const next = clamp(parsed ?? fallback ?? value);
    if (next !== value) onChange(next);
    setDraft(null);
  };

  return (
    <input
      id={id}
      type="number"
      value={draft ?? String(value)}
      min={min}
      max={max}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = parse(text);
        if (!commitOnBlur && parsed !== null && inRange(parsed) && parsed !== value) onChange(parsed);
      }}
      onBlur={(event) => {
        commit();
        onBlur?.(event);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        onKeyDown?.(event);
      }}
      {...props}
    />
  );
}
