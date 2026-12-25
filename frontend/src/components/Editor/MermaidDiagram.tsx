import { useEffect, useId, useState } from "react";
import mermaid from "mermaid";

export function MermaidDiagram({ source }: { source: string }) {
  const reactId = useId();
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const render = async () => {
      const id = "mermaid-" + reactId.replace(/[^a-zA-Z0-9_-]/g, "");
      const light = document.documentElement.dataset.mode === "light";

      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: light ? "default" : "dark",
      });

      try {
        const result = await mermaid.render(id, source);
        if (cancelled) return;
        setSvg(result.svg);
        setError("");
      } catch (renderError) {
        if (cancelled) return;
        setSvg("");
        setError(renderError instanceof Error ? renderError.message : "Unable to render Mermaid diagram");
      }
    };

    void render();

    const observer = new MutationObserver(() => void render());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [reactId, source]);

  if (error) {
    return (
      <div id={"mermaid-error-" + reactId} className="my-2 rounded-md border border-red-900/60 bg-red-950/20 p-3 text-xs text-red-300">
        Mermaid diagram error: {error}
      </div>
    );
  }

  return (
    <div
      id={"mermaid-diagram-" + reactId}
      className="my-2 flex min-h-16 justify-center overflow-x-auto [&_svg]:max-w-full"
      aria-label="Mermaid diagram"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
