import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { windowRange } from "./graph-window";

type Props = {
  heights: number[];
  render: (index: number) => ReactNode;
  scroll?: number;
  onScroll?: (top: number) => void;
};

export function GraphWindow({ heights, render, scroll = 0, onScroll }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [height, resize] = useState(400);
  const [top, move] = useState(scroll);
  const [focus, setFocus] = useState(-1);
  const offsets = [0];
  for (const h of heights) offsets.push(offsets[offsets.length - 1] + h);
  const [first, end] = windowRange(offsets, top, height);
  const visible = Array.from({ length: end - first }, (_, i) => first + i);
  // Keep the active row mounted if the pointer scrolls it out of view.
  if (focus >= 0 && focus < heights.length && !visible.includes(focus)) {
    visible.splice(focus < first ? 0 : visible.length, 0, focus);
  }

  useLayoutEffect(() => {
    const element = root.current!;
    const observer = new ResizeObserver(() => resize(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (heights.length) {
      root.current!.scrollTop = scroll;
      move(root.current!.scrollTop);
    }
  }, [heights.length, scroll]);

  return <div ref={root} className="min-h-24 flex-1 overflow-auto" onScroll={event => {
    const y = event.currentTarget.scrollTop;
    move(y);
    onScroll?.(y);
  }}>
    <div className="relative" style={{height: offsets[heights.length]}}>
      {visible.map(i => <div key={i} className="absolute inset-x-0"
        style={{top: offsets[i], height: heights[i]}}
        onFocus={() => setFocus(i)} onBlur={() => setFocus(-1)}>
        {render(i)}
      </div>)}
    </div>
  </div>;
}
