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
  const marker = join(root, "base.txt");
  // Reuse existing checkouts in place: moving one could break linked worktrees.
  const legacy = existsSync(marker) && !existsSync(join(root, "Pilot")) && !existsSync(join(root, "Host"));
  const pilot = join(root, legacy ? "Controller" : "Pilot"), host = join(root, legacy ? "Agent" : "Host");
  await mkdir(root, { recursive: true });
  if (!existsSync(marker)) {
    // Never populate or reset an existing folder, even after an interrupted setup.
    if ([pilot, host, join(root, "Controller"), join(root, "Agent")].some(existsSync)) {
      throw Error("Incomplete pair fixtures in " + root + ". Choose a fresh CE_ADE_PAIR_ROOT.");
    }
    await mkdir(pilot);
    git(pilot, "init", "-b", "main");
    await writeFile(join(pilot, ".gitignore"), "/.ce-ade/\n", { flag: "wx" });
    await writeFile(join(pilot, "README.md"), "# Pair workspace\n\nEdit on either computer, then compare changes.\n", { flag: "wx" });
    git(pilot, "add", "README.md", ".gitignore");
    git(pilot, "-c", "user.name=ce-ade test", "-c", "user.email=pair@example.invalid",
      "-c", "commit.gpgsign=false", "commit", "-m", "Shared starting point");
    git(root, "clone", "--no-local", "--", pilot, host);
    git(host, "remote", "remove", "origin");
    await writeFile(marker, git(pilot, "rev-parse", "HEAD"), { flag: "wx" });
  }
  const base = (await readFile(marker, "utf8")).trim();
  const result = {};
  for (const [role, project] of Object.entries({ pilot, host })) {
    const prefix = legacy ? (role === "pilot" ? "controller" : "agent") : role;
    const inbox = join(root, prefix + "-inbox");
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
