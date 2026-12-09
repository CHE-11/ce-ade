import { useId } from "react";
import { cn } from "@/lib/cn";

type AppLogoProps = {
  id?: string;
  className?: string;
  /** Draws only the brackets and spark, without the dark tile. */
  bare?: boolean;
};

export function AppLogo({ id = "app-logo", className, bare = false }: AppLogoProps) {
  const gradient = `${useId()}-tile`;
  return (
    <svg
      id={id}
      viewBox={bare ? "180 140 740 600" : "64 64 896 896"}
      className={cn("size-6 shrink-0", className)}
      role="img"
      aria-label="ce-ade"
    >
      {bare ? null : (
        <>
          <defs id={`${id}-defs`}>
            <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
              <stop id={`${id}-tile-top`} offset="0" stopColor="#1d2029" />
              <stop id={`${id}-tile-bottom`} offset="1" stopColor="#0c0d12" />
            </linearGradient>
          </defs>
          <rect id={`${id}-tile`} x="64" y="64" width="896" height="896" rx="200" fill={`url(#${gradient})`} />
        </>
      )}
      <g id={`${id}-mark`} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="72">
        <polyline id={`${id}-open`} points="370,372 236,512 370,652" stroke={bare ? "currentColor" : "#e7e9f0"} />
        <polyline id={`${id}-close`} points="654,372 788,512 654,652" stroke={bare ? "currentColor" : "#e7e9f0"} />
        <line id={`${id}-slash`} x1="565" y1="330" x2="459" y2="694" stroke="#7c8cff" />
      </g>
      <path
        id={`${id}-spark`}
        d="M800 160 Q811 229 880 240 Q811 251 800 320 Q789 251 720 240 Q789 229 800 160 Z"
        fill="#7c8cff"
      />
    </svg>
  );
}
