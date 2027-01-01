import type Markdown from "react-markdown";

type Plugin = Extract<NonNullable<Parameters<typeof Markdown>[0]["remarkPlugins"]>[number], (...args: never[]) => unknown>;
type Processor = ThisParameterType<Plugin>;
type Tree = ReturnType<NonNullable<Processor["parser"]>>;

// Only cache the GFM parser output. Sanitization, mentions and project-aware
// links still run for each mount. Never retain React elements or their owners.
const trees = new Map<string, Tree>();
let characters = 0;
const MAX_CHARACTERS = 256 * 1024;
const MAX_ENTRIES = 128;

export function remarkCompleted(this: Processor) {
  const parse = this.parser;
  if (!parse) return;
  this.parser = (source, file) => {
    if (!source || source.length > 64 * 1024) return parse(source, file);
    const cached = trees.get(source);
    if (cached) {
      trees.delete(source);
      trees.set(source, cached);
      return cached;
    }
    const tree = parse(source, file);
    trees.set(source, tree);
    characters += source.length;
    while (characters > MAX_CHARACTERS || trees.size > MAX_ENTRIES) {
      const oldest = trees.keys().next().value!;
      trees.delete(oldest);
      characters -= oldest.length;
    }
    return tree;
  };
}
