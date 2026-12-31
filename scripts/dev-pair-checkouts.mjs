import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    cwd, encoding: "utf8", timeout: 20000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export async function checkouts(root) {
  const controller = join(root, "Controller"), agent = join(root, "Agent");
  const marker = join(root, "base.txt");
  await mkdir(root, { recursive: true });
  if (!existsSync(marker)) {
    // Never populate or reset an existing folder, even after an interrupted setup.
    if (existsSync(controller) || existsSync(agent)) throw Error("Incomplete pair fixtures in " + root + ". Choose a fresh CE_ADE_PAIR_ROOT.");
    await mkdir(controller);
    git(controller, "init", "-b", "main");
    await writeFile(join(controller, ".gitignore"), "/.ce-ade/\n", { flag: "wx" });
    await writeFile(join(controller, "README.md"), "# Pair workspace\n\nEdit on either computer, then compare changes.\n", { flag: "wx" });
    git(controller, "add", "README.md", ".gitignore");
    git(controller, "-c", "user.name=ce-ade test", "-c", "user.email=pair@example.invalid",
      "-c", "commit.gpgsign=false", "commit", "-m", "Shared starting point");
    git(root, "clone", "--no-local", "--", controller, agent);
    git(agent, "remote", "remove", "origin");
    await writeFile(marker, git(controller, "rev-parse", "HEAD"), { flag: "wx" });
  }
  const base = (await readFile(marker, "utf8")).trim();
  const result = {};
  for (const [role, project] of Object.entries({ controller, agent })) {
    const inbox = join(root, role + "-inbox");
    await mkdir(inbox, { recursive: true });
    if (!/^[0-9a-f]{40,64}$/.test(base) || !(await lstat(join(project, ".git"))).isDirectory()
        || await realpath(project) !== resolve(project) || await realpath(inbox) !== resolve(inbox)
        || git(project, "rev-list", "--max-parents=0", "--first-parent", "HEAD") !== base) {
      throw Error("Unexpected pair checkout in " + root + ". Choose a fresh CE_ADE_PAIR_ROOT.");
    }
    result[role] = { project, inbox };
  }
  return result;
}
