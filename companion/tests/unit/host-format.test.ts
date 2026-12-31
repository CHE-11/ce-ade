import { expect, it } from "vitest";
import { formattedDraft } from "../../src/lib/host-format";

it("previews unordered UTF-16 edits while preserving CRLF and rejecting corrupt ranges", () => {
  const replace = (line: number, a: number, b: number, newText = "") => ({
    range: { start: { line, character: a }, end: { line, character: b } }, newText,
  });
  const text = "x😃  \r\n y\n";
  expect(formattedDraft(text, [replace(1,0,1,"  "),replace(0,3,5)])).toBe("x😃\r\n  y\n");
  for (const invalid of [[replace(0,2,3)], [replace(0,4,6)], [replace(1,1,0)],
    [replace(0,0,4),replace(0,3,4)], [replace(3,0,0)], [replace(0,0,0,"\0")]]) {
    expect(() => formattedDraft(text, invalid)).toThrow();
  }
});
