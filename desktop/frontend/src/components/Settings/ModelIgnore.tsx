import { cn } from "@/lib/cn";
import { ChangedMark, useChangedClass } from "./setting-changed";

type Props = {
  id: string;
  scope: string;
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
};

export function ModelIgnore({ id, scope, value, busy, onChange }: Props) {
  const changed = useChangedClass(id);
  return (
    <section id={id} className={cn("rounded-lg border border-zinc-800 bg-zinc-950/60 p-3", changed)}>
      <h3 id={`${id}-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
        <ChangedMark id={id} />
        <label id={`${id}-label`} htmlFor={`${id}-input`}>Model Ignore</label>
      </h3>
      <p id={`${id}-hint`} className="mt-1 text-xs leading-4 text-zinc-400">
        Exclude models from {scope} by name, ID or provider. Enter one case-insensitive glob per line. * matches any text and ? matches one character.
      </p>
      <textarea
        id={`${id}-input`}
        aria-describedby={`${id}-hint`}
        rows={3}
        value={value}
        disabled={busy}
        spellCheck={false}
        placeholder={"anthropic/*\n*preview*"}
        onChange={event => onChange(event.target.value)}
        className="mt-2 block min-h-16 w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 font-mono text-xs leading-5 text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-sky-500 disabled:opacity-50"
      />
    </section>
  );
}
