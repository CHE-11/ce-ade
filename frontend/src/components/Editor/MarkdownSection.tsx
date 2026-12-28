import { ChevronRight } from "lucide-react";
import { Children, createContext, useContext, type ComponentPropsWithoutRef } from "react";
import type { ExtraProps } from "react-markdown";
import { cn } from "../../lib/cn";

type FoldContext = {
  id: string;
  offset: number;
  continues: boolean;
  folded: ReadonlySet<number>;
  toggle: (line: number) => void;
};

export const MarkdownFolds = createContext<FoldContext | null>(null);

export function MarkdownSection({ node, children, ...props }: ComponentPropsWithoutRef<"section"> & ExtraProps) {
  const context = useContext(MarkdownFolds);
  const start = node?.properties["data-md-section"];
  if (!context || typeof start !== "number") return <section id={props.id} {...props}>{children}</section>;

  const line = start + context.offset;
  const id = context.id + "-section-" + line;
  const [heading, ...body] = Children.toArray(children);
  const headingNode = node?.children[0];
  const isLargeHeading = headingNode?.type === "element" && (headingNode.tagName === "h1" || headingNode.tagName === "h2");
  const canFold = body.some(child => typeof child !== "string" || child.trim()) ||
    (context.continues && node?.properties["data-md-trailing"] === true);
  const collapsed = canFold && context.folded.has(line);
  const label = (collapsed ? "Expand " : "Collapse ") + (node?.properties["data-md-title"] || "section");

  return (
    <section id={id} className={cn("first:mt-0", isLargeHeading ? "mt-4" : "mt-3")}>
      <div id={id + "-heading"} className="relative">
        {heading}
        {canFold ? (
          <button
            id={id + "-toggle"}
            type="button"
            title={label}
            aria-label={label}
            aria-expanded={!collapsed}
            aria-controls={id + "-body"}
            className={cn("absolute top-0 -left-5 my-auto -translate-x-[2px] flex size-5 cursor-pointer items-center justify-center rounded hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-400",
              // Exclude the padding and underline below H1 and H2 from the centering area.
              isLargeHeading ? "bottom-[calc(var(--spacing)+1px)]" : "bottom-0",
              collapsed ? "text-zinc-200" : "text-zinc-500")}
            onClick={() => context.toggle(line)}
          >
            <ChevronRight id={id + "-icon"} aria-hidden size={14} className={cn(!collapsed && "rotate-90")} />
          </button>
        ) : null}
      </div>
      <div id={id + "-body"} data-md-body={line} hidden={collapsed}>{body}</div>
    </section>
  );
}
