import { Fragment, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import type { markdownFrontMatter } from "../../lib/markdown-selection";

type Props = {
  id: string;
  header: NonNullable<ReturnType<typeof markdownFrontMatter>>;
  children?: ReactNode;
};

export function MarkdownFrontMatter({ id, header, children }: Props) {
  return (
    <pre id={id} aria-label="YAML front matter" data-md-start={children ? undefined : 1} data-md-end={children ? undefined : header.last}
      className={cn("mb-4 rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2 font-mono text-xs leading-5 text-zinc-200",
        !children && "grid grid-cols-[fit-content(35%)_minmax(0,1fr)] gap-x-2 whitespace-normal wrap-anywhere [&>span]:min-h-[1lh] [&>span]:whitespace-pre-wrap")}>
      {children ?? header.rows.map(({ start, key, value }, index) => (
        <Fragment key={start}>
          {index > 0 && "\n"}
          {key && <span data-md-text={start} className="text-sky-300">{key}</span>}
          <span data-md-text={start + key.length} className={cn(!key && "col-span-full", /^\s*#/.test(value) && "text-zinc-400")}>{value}</span>
        </Fragment>
      ))}
    </pre>
  );
}
