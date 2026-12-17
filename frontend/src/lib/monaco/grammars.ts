import * as monaco from "monaco-editor";
import type { languages } from "monaco-editor";
import { language as javascript } from "monaco-editor/languages/definitions/javascript/javascript.js";
import { language as typescript } from "monaco-editor/languages/definitions/typescript/typescript.js";

const CONTROL = ["if", "else", "for", "while", "do", "switch", "case", "default", "break", "continue", "return", "throw", "try", "catch", "finally", "await", "yield", "import", "export", "from", "as"];
const CONSTANTS = ["true", "false", "null", "undefined", "NaN", "Infinity"];
const LANGUAGE_VARIABLES = ["this", "super"];
const PRIMITIVES = ["any", "unknown", "never", "void", "string", "number", "boolean", "bigint", "symbol", "object"];

/** A tag name: lowercase is an HTML element, capitalized or dotted is a component. */
const TAG_NAME = {
  cases: {
    "[A-Z].*|[\\w$]+\\..*": { token: "tag.component", next: "@jsxTag" },
    "@default": { token: "tag", next: "@jsxTag" },
  },
};

/**
 * Monaco tokenizes `.tsx` and `.jsx` as plain TypeScript and JavaScript, so tags, attributes,
 * control keywords, calls and properties all came out as the same few colors.
 * Tags are only recognized after whitespace or punctuation so `Array<T>` stays a generic.
 */
function extend(base: languages.IMonarchLanguage): languages.IMonarchLanguage {
  const tokenizer = base.tokenizer as Record<string, languages.IMonarchLanguageRule[]>;
  const identifier: languages.IMonarchLanguageRule = [
    /#?[a-z_$][\w$]*/,
    {
      cases: {
        "@control": "keyword.control",
        "@constants": "constant.language",
        "@languageVariables": "variable.language",
        "@primitives": "type.primitive",
        "@keywords": "keyword",
        "@default": "identifier",
      },
    },
  ];
  const jsx: languages.IMonarchLanguageRule[] = [
    [/(<\/)([A-Za-z_$][\w$.\-:]*)(\s*)(>)/, ["delimiter.tag", { cases: { "[A-Z].*|[\\w$]+\\..*": "tag.component", "@default": "tag" } }, "", "delimiter.tag"]],
    [/<\/>/, "delimiter.tag"],
    [/([(\[{,?:=]|=>|&&|\|\||\?\?)(\s*)(<)([A-Za-z_$][\w$.\-:]*)(?=[\s/>]|$)/, ["delimiter", "", "delimiter.tag", TAG_NAME]],
    [/(return)(\s*)(<)([A-Za-z_$][\w$.\-:]*)(?=[\s/>]|$)/, ["keyword.control", "", "delimiter.tag", TAG_NAME]],
    [/(\s+)(<)([A-Za-z_$][\w$.\-:]*)(?=[\s/>]|$)/, ["", "delimiter.tag", TAG_NAME]],
  ];
  const members: languages.IMonarchLanguageRule[] = [
    [/\.\.\./, "delimiter"],
    [/(\?\.|\.)(#?[A-Za-z_$][\w$]*)(?=\s*(?:<[^<>]*>)?\s*\()/, ["delimiter", "function"]],
    [/(\?\.|\.)(#?[A-Za-z_$][\w$]*)/, ["delimiter", "identifier.property"]],
    [/@[A-Za-z_$][\w$.]*/, "annotation"],
    [/#?[a-z_$][\w$]*(?=\s*\()/, { cases: { "@control": "keyword.control", "@keywords": "keyword", "@default": "function" } }],
  ];
  const common = tokenizer.common.map((rule) => {
    const pattern = Array.isArray(rule) ? rule[0] : null;
    return pattern instanceof RegExp && pattern.source === "#?[a-z_$][\\w$]*" ? identifier : rule;
  });
  return {
    ...base,
    control: CONTROL,
    constants: CONSTANTS,
    languageVariables: LANGUAGE_VARIABLES,
    primitives: base.tokenPostfix === ".ts" ? PRIMITIVES : [],
    tokenizer: {
      ...tokenizer,
      common: [...jsx, ...members, ...common],
      jsxTag: [
        [/\s+/, ""],
        [/\/?>/, { token: "delimiter.tag", next: "@pop" }],
        [/\{/, { token: "delimiter.bracket", next: "@jsxExpression" }],
        [/[A-Za-z_$][\w$\-:.]*/, "attribute.name"],
        [/=/, "delimiter"],
        [/"([^"\\]|\\.)*"/, "attribute.value"],
        [/'([^'\\]|\\.)*'/, "attribute.value"],
        [/\/\*/, "comment", "@comment"],
        [/\/\/.*$/, "comment"],
        [/./, ""],
      ],
      jsxExpression: [
        [/\{/, { token: "delimiter.bracket", next: "@push" }],
        [/\}/, { token: "delimiter.bracket", next: "@pop" }],
        { include: "common" },
      ],
    },
  };
}

let registered = false;

/** Replaces the lazy built-in grammars before any model asks for them. */
export function registerGrammars() {
  if (registered) return;
  registered = true;
  monaco.languages.register({ id: "markdown", extensions: [".mdc"] });
  monaco.languages.setMonarchTokensProvider("typescript", extend(typescript));
  monaco.languages.setMonarchTokensProvider("javascript", extend(javascript));
}
