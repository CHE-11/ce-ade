import Markdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

function Table({ children }: { children?: React.ReactNode }) {
  return (
    <div className="chatTable" tabIndex={0} role="region" aria-label="Table">
      <table>{children}</table>
    </div>
  );
}

export function ChatMarkdown({ components, ...props }: Options) {
  return (
    <Markdown
      {...props}
      remarkPlugins={[remarkGfm]}
      components={{ table: Table, ...components }}
    />
  );
}
