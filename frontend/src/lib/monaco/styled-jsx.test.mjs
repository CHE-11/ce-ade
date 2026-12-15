import test from "node:test";
import assert from "node:assert/strict";
import { getCSSLanguageService } from "vscode-css-languageservice";
import { TextDocument } from "vscode-languageserver-textdocument";
import { styledJsx } from "./styled-jsx.ts";

test("recognizes style jsx and tagged CSS without touching JS strings or comments", () => {
  const source = [
    '// css`comment`', 'const example = "css`string`";',
    'const styles = css`a{}`;', 'const global = css.global`b{}`;', 'const scoped = css.resolve`c{}`;',
    'const view = <><style>{`plain`}</style><style global jsx>{`d{}`}</style></>;',
  ].join("\r\n");
  for (const path of ["app.jsx", "app.tsx", "app.js"]) {
    const projection = styledJsx(source, path);
    assert.equal(projection.text.replace(/\s/g, ""), "a{}b{}c{}d{}");
    assert.equal(projection.text.length, source.length);
  }
});

test("CSS edits cannot cross expressions, nested braces or attached units", () => {
  const source = 'const emoji = "🌱"; const x = css`p { width: ${fn({x: 1})}%; height: ${n}px; color: red }`';
  const projection = styledJsx(source, "styles.ts");
  assert.equal(projection.text.indexOf("color"), source.indexOf("color"));
  for (const part of ["fn", "%", "px", "emoji"]) assert.equal(projection.contains(source.indexOf(part)), false);
  assert.equal(projection.contains(source.indexOf("width"), source.indexOf("red")), false);
  assert.ok(projection.contains(source.indexOf("red")));
});

test("service returns colors, hover, diagnostics and fixes at TSX coordinates", () => {
  const source = 'return <style jsx>{`p { width: ${n}%; colr: red; color: #abc; }`}</style>';
  const css = getCSSLanguageService();
  const doc = TextDocument.create("file:///app.tsx", "css", 1, styledJsx(source, "app.tsx").text);
  const sheet = css.parseStylesheet(doc);
  const diagnostics = css.doValidation(doc, sheet);
  assert.deepEqual(diagnostics.map(d => d.range.start.character), [source.indexOf("colr")]);
  assert.ok(css.doCodeActions2(doc, diagnostics[0].range, { diagnostics }, sheet).length);
  assert.ok(css.doHover(doc, doc.positionAt(source.indexOf("color")), sheet));
  assert.ok(css.findDocumentColors(doc, sheet).some(c => c.range.start.character === source.indexOf("#abc")));
});

test("custom property navigation and symbols use the original document", () => {
  const source = 'const styles = css.global`p { --brand: red; color: var(--brand) }`';
  const css = getCSSLanguageService();
  const doc = TextDocument.create("file:///app.ts", "css", 1, styledJsx(source, "app.ts").text);
  const sheet = css.parseStylesheet(doc);
  const position = doc.positionAt(source.lastIndexOf("brand"));
  assert.equal(css.findDefinition(doc, position, sheet).range.start.character, source.indexOf("--brand"));
  assert.equal(css.findReferences(doc, position, sheet).length, 2);
  assert.equal(css.findDocumentHighlights(doc, position, sheet).length, 2);
  assert.equal(css.findDocumentSymbols2(doc, sheet)[0].name, "p");
});

test("completion works in an unfinished template", () => {
  const source = "const s = css`p { col";
  const css = getCSSLanguageService();
  const doc = TextDocument.create("file:///app.ts", "css", 1, styledJsx(source, "app.ts").text);
  assert.ok(css.doComplete(doc, doc.positionAt(source.length), css.parseStylesheet(doc)).items.some(i => i.label === "color"));
});
