import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { injectCsp } from "../../src/lib/csp.mjs";

it("hashes inline scripts, ignores external script tags and pins the relay WebSocket origin", () => {
  const inlineA = 'try{localStorage.getItem("appearance")}catch{}';
  const inlineB = 'self.__next_f.push([1,"flight"])';
  const html = `<!DOCTYPE html><html><head><meta charSet="utf-8"/><script src="/_next/static/chunk.js" async=""></script><script>${inlineA}</script></head><body><script id="_R_">${inlineB}</script></body></html>`;
  const out = injectCsp(html, "https://relay.example.org");
  const hash = (body: string) => "'sha256-" + createHash("sha256").update(body, "utf8").digest("base64") + "'";

  expect(out.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(out.indexOf("<script"));
  expect(out).toContain(`script-src 'self' ${hash(inlineA)} ${hash(inlineB)}`);
  expect(out).toContain("connect-src 'self' wss://relay.example.org");
  expect(out).toContain("img-src 'self' data:");
  expect(out).toContain("object-src 'none'; base-uri 'none'; form-action 'none'");
  expect(out).not.toContain("frame-ancestors");
  expect(() => injectCsp(out, "https://relay.example.org")).toThrow(/already contains/);
  expect(() => injectCsp(html, "http://relay.example.org")).toThrow(/HTTPS/);
  expect(() => injectCsp("<html><head></head></html>", "https://relay.example.org")).toThrow(/charSet/);
});
