import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
export default function config(phase: string): NextConfig {
  const proxy =
    phase === PHASE_DEVELOPMENT_SERVER && process.env.COMPANION_PROXY === "1";
  return {
    ...(proxy
      ? {
          async rewrites() {
            return [
              {
                source: "/api/v1/:path*",
                destination: "http://127.0.0.1:41731/api/v1/:path*",
              },
            ];
          },
        }
      : { output: "export", trailingSlash: true }),
    devIndicators: false,
    images: { unoptimized: true },
  };
}
