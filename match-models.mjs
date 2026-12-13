import fs from "fs";
import os from "os";
import path from "path";

const catalog = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), "models-dev-api.json"), "utf8"));

function dump(pred, label) {
  console.log("\n##", label);
  for (const [pid, provider] of Object.entries(catalog)) {
    for (const [key, model] of Object.entries(provider.models || {})) {
      const mid = String(model.id || key);
      const name = String(model.name || "");
      if (pred(mid, name, key, pid)) {
        console.log(pid, "|", mid, "|", name, "|", model.family, "|", JSON.stringify(model.cost || null));
      }
    }
  }
}

dump((mid, name) => /composer/i.test(mid) || /composer/i.test(name), "composer");
dump((mid, name) => /muse-spark/i.test(mid) || /muse spark/i.test(name), "muse-spark");
dump((mid, name) => /glm-5\.?p?3/i.test(mid) || /glm.?5\.3/i.test(name), "glm 5.3");
dump((mid, name) => /deepseek/i.test(mid) && /v4/i.test(mid), "deepseek v4");
dump((mid, name) => /gemini-3\.1-pro/i.test(mid), "gemini-3.1-pro");
dump((mid, name) => /gemini-3-flash/i.test(mid) || mid === "gemini-3-flash-preview", "gemini-3-flash");
dump((mid) => /claude-sonnet-4($|-)/.test(mid) && !/claude-sonnet-4-/.test(mid), "claude-sonnet-4 exact-ish");
dump((mid, name, key, pid) => pid === "anthropic", "anthropic models");
dump((mid, name, key, pid) => pid === "google" && /gemini-3/.test(mid), "google gemini-3");
dump((mid, name, key, pid) => pid === "xai", "xai models");
dump((mid, name, key, pid) => pid === "deepseek", "deepseek models");
dump((mid, name, key, pid) => pid === "zhipuai" || pid === "zai", "glm models");
dump((mid, name) => /^default$/i.test(mid), "default id");

const unmatchedNeedles = ["composer", "spark", "ember", "wonder", "neon", "carbon"];
