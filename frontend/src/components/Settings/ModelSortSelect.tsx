import type { ModelSort } from "@/lib/agent-models";

type Props = {
  id: string;
  value: ModelSort;
  onChange: (sort: ModelSort) => void;
};

export function ModelSortSelect({ id, value, onChange }: Props) {
  return (
    <label id={`${id}-label`} className="ml-auto flex items-center gap-1.5 text-[11px] text-zinc-400">
      Sort by
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value as ModelSort)}
        className="h-6 rounded-md border border-zinc-700 bg-zinc-950 px-1.5 text-[11px] text-zinc-100 outline-none focus:border-sky-500"
      >
        <option id={`${id}-default`} value="default">Default order</option>
        <option id={`${id}-price-asc`} value="price-asc">Price $-$$$$</option>
        <option id={`${id}-price-desc`} value="price-desc">Price $$$$-$</option>
        <option id={`${id}-updated-desc`} value="updated-desc">Updated ↓</option>
        <option id={`${id}-updated-asc`} value="updated-asc">Updated ↑</option>
        <option id={`${id}-release-desc`} value="release-desc">Release ↓</option>
        <option id={`${id}-release-asc`} value="release-asc">Release ↑</option>
      </select>
    </label>
  );
}
