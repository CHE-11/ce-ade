// acpx 0.23 routes named prompts through a detached queue owner even when
// the CLI has a PTY. Use its direct session transport for this process only.
// Keep the CLI's session lookup, --expect-record, MCP config and policy parsing.
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const entry = pathToFileURL(process.argv[1]).href;
if (registerHooks) {
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== entry || loaded.format !== "module") return loaded;
      const source = loaded.source.toString();
      const binding = "{ sendSession }] = await Promise.all([";
      if (!source.includes(binding)) return loaded;
      // Older distributions without the direct transport keep their CLI behavior.
      return { ...loaded, source: source.replace(binding,
        "{ sendSession: queuedSend, sendSessionDirect: sendSession = queuedSend }] = await Promise.all([") };
    },
  });
}
import(entry);
