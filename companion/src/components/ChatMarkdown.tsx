import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

function Table({ children }: { children?: React.ReactNode }) {
  return (
    <div className="chatTable" tabIndex={0} role="region" aria-label="Table">
      <table>{children}</table>
    </div>
  );
}

/** Only absolute web and mail links leave the app. Relative links could reach Companion's own routes. */
export function externalHref(href: unknown) {
  if (typeof href !== "string") return;
  try {
    const url = new URL(href);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : undefined;
  } catch { return; }
}

// Agent text can carry prompt-injected Markdown, so nothing loads or navigates without a tap.
const Link: Components["a"] = ({ href, children }) => {
  const safe = externalHref(href);
  return safe ? <a href={safe} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
};

// A remote image would load as soon as the chat opens and could carry chat text in its address.
const Picture: Components["img"] = ({ src, alt }) => {
  const safe = externalHref(src);
  const label = alt?.trim() ? "Image: " + alt.trim() : "Image";
  return safe ? <a href={safe} target="_blank" rel="noopener noreferrer">{label}</a> : <span>{label}</span>;
};

export function ChatMarkdown({ components, ...props }: Options) {
  return (
    <Markdown
      {...props}
      remarkPlugins={[remarkGfm]}
      components={{ table: Table, ...components, a: Link, img: Picture }}
    />
  );
}
