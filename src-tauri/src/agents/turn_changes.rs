//! A checkout-local baseline lives only for the duration of backend.send.
use super::{PromptRequest, chat_projects};
use crate::git::{
    command::git,
    review::{Pair, allowed, blob, disk},
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

type Image = Result<Option<String>, String>;
type Files = BTreeMap<String, Image>;
const MAX_FILES: usize = 3000;
const BUDGET: usize = 8 * 1024 * 1024;

struct Baseline {
    root: PathBuf,
    head: Option<String>,
    dirty: Files,
    git: bool,
}

#[derive(Serialize)]
pub struct Observation {
    repo: String,
    path: String,
    pair: Option<Pair>,
    error: Option<String>,
}

#[derive(Serialize, Default)]
pub struct Capture {
    files: Vec<Observation>,
    partial: bool,
}

pub struct Turn {
    roots: Vec<Baseline>,
    partial: bool,
}

fn candidates(root: &Path, head: Option<&str>) -> Result<BTreeSet<String>, String> {
    let mut names = git(root, &["ls-files", "-z", "--others", "--exclude-standard"])?;
    names.push('\0');
    if let Some(rev) = head {
        names += &git(
            root,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--name-only",
                "-z",
                rev,
                "--",
            ],
        )?;
    } else {
        names += &git(root, &["ls-files", "--cached", "-z"])?;
    }
    Ok(names
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect())
}

fn charge(image: &Image, budget: &mut usize) -> bool {
    let size = image
        .as_ref()
        .ok()
        .and_then(|s| s.as_ref())
        .map_or(0, String::len);
    if size > *budget {
        return false;
    }
    *budget -= size;
    true
}

fn scan(root: &Path, budget: &mut usize, partial: &mut bool) -> Option<Baseline> {
    let repo = root.join(".git").exists();
    let mut head = None;
    let mut dirty = Files::new();
    let mut add = |path: String| {
        if !allowed(root, &path) {
            return;
        }
        let image = disk(root, &path);
        if charge(&image, budget) {
            dirty.insert(path, image);
        } else {
            *partial = true;
            dirty.insert(path, Err("Turn capture limit reached".into()));
        }
    };
    if repo {
        head = git(root, &["rev-parse", "--verify", "HEAD"])
            .ok()
            .map(|s| s.trim().to_string());
        let paths = candidates(root, head.as_deref()).ok()?;
        // Omitting dirty baselines would incorrectly attribute earlier edits.
        if paths.len() > MAX_FILES {
            return None;
        }
        for path in paths {
            add(path);
        }
    } else {
        let excluded = crate::agent_ignore::matcher(root);
        let walk = ignore::WalkBuilder::new(root)
            .follow_links(false)
            .require_git(false)
            .git_global(false)
            .filter_entry(|entry| {
                !matches!(
                    entry.file_name().to_str(),
                    Some("node_modules" | "target" | "dist" | "build")
                )
            })
            .build();
        for (i, entry) in walk.enumerate() {
            if i > MAX_FILES {
                return None;
            }
            let entry = entry.ok()?;
            if !entry.file_type()?.is_file() {
                continue;
            }
            let path = entry
                .path()
                .strip_prefix(root)
                .ok()?
                .to_str()?
                .replace('\\', "/");
            if !excluded(&path, false) {
                add(path);
            }
        }
    }
    Some(Baseline {
        root: root.to_owned(),
        head,
        dirty,
        git: repo,
    })
}

impl Turn {
    pub fn start(app: &tauri::AppHandle, req: &PromptRequest) -> Option<Self> {
        if matches!(
            req.permission_mode.as_str(),
            "deny-all" | "read-project-strict"
        ) || super::freehand::is(&req.agent)
        {
            return None;
        }
        let mut paths = req.checkout_roots();
        if !req.additional_projects.is_empty() {
            chat_projects::instructions(app, req).ok()?;
            paths.extend(
                req.additional_projects
                    .iter()
                    .filter(|p| !p.read_only())
                    .map(|p| PathBuf::from(&p.path)),
            );
        }
        let mut turn = Self {
            roots: vec![],
            partial: paths.len() > 12,
        };
        let mut budget = BUDGET;
        for root in paths.into_iter().take(12) {
            if let Some(base) = scan(&root, &mut budget, &mut turn.partial) {
                turn.roots.push(base);
            } else {
                turn.partial = true;
            }
        }
        Some(turn)
    }

    pub fn finish(self) -> Capture {
        let mut result = Capture {
            partial: self.partial,
            ..Default::default()
        };
        let mut budget = BUDGET;
        for base in self.roots {
            let root = &base.root;
            if root.join(".git").exists() != base.git {
                result.partial = true;
                continue;
            }
            let mut after = Files::new();
            let mut names = if base.git {
                let Ok(paths) = candidates(root, base.head.as_deref()) else {
                    result.partial = true;
                    continue;
                };
                paths
            } else {
                // Temporary scan storage is released per root. Charge the shared
                // result budget only for pairs retained after comparison.
                let mut scan_budget = BUDGET;
                let Some(end) = scan(root, &mut scan_budget, &mut result.partial) else {
                    result.partial = true;
                    continue;
                };
                after = end.dirty;
                after.keys().cloned().collect()
            };
            // A previously dirty file may now match HEAD. Always compare it.
            names.extend(base.dirty.keys().cloned());
            let tracked = base.head.as_ref().and_then(|rev| {
                if names.len() < 12 {
                    return None;
                }
                git(root, &["ls-tree", "--name-only", "-r", "-z", rev])
                    .ok()
                    .map(|s| {
                        s.split_terminator('\0')
                            .map(str::to_owned)
                            .collect::<BTreeSet<_>>()
                    })
            });
            for path in names {
                if result.files.len() >= MAX_FILES || budget == 0 {
                    result.partial = true;
                    break;
                }
                if !allowed(root, &path) {
                    continue;
                }
                let new = if base.git {
                    disk(root, &path)
                } else {
                    after.remove(&path).unwrap_or(Ok(None))
                };
                let old = if let Some(image) = base.dirty.get(&path) {
                    image.clone()
                } else if tracked.as_ref().is_some_and(|set| !set.contains(&path)) {
                    Ok(None)
                } else if let Some(rev) = &base.head {
                    match blob(root, rev, &path) {
                        Ok(s) => Ok(Some(s)),
                        Err(e) => match git(
                            root,
                            &["--literal-pathspecs", "ls-tree", "-z", rev, "--", &path],
                        ) {
                            Ok(raw) if raw.is_empty() => Ok(None),
                            _ => Err(e),
                        },
                    }
                } else {
                    Ok(None)
                };
                if old == new {
                    // A read failure on both sides cannot establish a change.
                    if old.is_err() {
                        result.partial = true;
                    }
                    continue;
                }
                if !charge(&old, &mut budget) || !charge(&new, &mut budget) {
                    result.partial = true;
                    break;
                }
                let (pair, error) = match (old, new) {
                    (Ok(before), Ok(after)) => (Some(Pair { before, after }), None),
                    (Err(e), _) | (_, Err(e)) => (None, Some(e)),
                };
                result.files.push(Observation {
                    repo: root.to_string_lossy().into_owned(),
                    path,
                    pair,
                    error,
                });
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::review::{list, pair};
    use std::fs;

    #[test]
    fn linked_roots_keep_distinct_pairs_and_share_only_the_result_budget() {
        let dir = std::env::current_dir().unwrap().join("target")
            .join(format!("linked-capture-{}", uuid::Uuid::new_v4()));
        let mut roots = Vec::new();
        let mut budget = BUDGET;
        let mut partial = false;
        for id in 0..2 {
            let path = dir.join(id.to_string());
            fs::create_dir_all(&path).unwrap();
            for i in 0..4 {
                fs::write(path.join(format!("stable{i}")), vec![b'x'; 950_000]).unwrap();
            }
            fs::write(path.join("same.txt"), "before").unwrap();
            roots.push(scan(&path, &mut budget, &mut partial).unwrap());
            fs::write(path.join("same.txt"), id.to_string().repeat(400_000)).unwrap();
        }
        let captured = Turn { roots, partial }.finish();
        assert!(!captured.partial);
        assert_eq!(captured.files.len(), 2);
        assert_ne!(captured.files[0].repo, captured.files[1].repo);
        for (i, file) in captured.files.iter().enumerate() {
            assert_eq!(file.path, "same.txt");
            let pair = file.pair.as_ref().unwrap();
            assert_eq!(pair.before.as_deref(), Some("before"));
            assert!(pair.after.as_ref().unwrap().starts_with(&i.to_string()));
        }
        let mut tiny = 1;
        let base = scan(&dir.join("0"), &mut tiny, &mut partial).unwrap();
        assert!(partial);
        assert!(base.dirty["same.txt"].is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn turn_changes_separate_index_disk_and_frozen_history() {
        let root = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("turn-changes-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let run = |args: &[&str]| git(&root, args).unwrap();
        run(&["init", "-b", "main"]);
        run(&["config", "core.autocrlf", "false"]);
        assert!(list(&root).unwrap().is_empty());
        let path = "two words ü.txt";
        let write = |s: &str| fs::write(root.join(path), s).unwrap();
        write("base\n");
        run(&["add", "--", path]);
        assert_eq!(list(&root).unwrap()[0].scope, "Staged");
        let commit = || {
            run(&[
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "user.name=Test",
                "commit",
                "--no-gpg-sign",
                "-m",
                "test",
            ])
        };
        commit();
        write("index\n");
        run(&["add", "--", path]);
        write("dirty\n");
        let entries = list(&root).unwrap();
        assert_eq!(entries.len(), 2);
        for (entry, (old, new)) in entries
            .iter()
            .zip([("base\n", "index\n"), ("index\n", "dirty\n")])
        {
            assert_eq!((entry.additions, entry.deletions), (Some(1), Some(1)));
            let p = pair(&root, &entry.scope, path, None, &entry.status).unwrap();
            assert_eq!(p.before.as_deref(), Some(old));
            assert_eq!(p.after.as_deref(), Some(new));
        }
        let start = || {
            let mut budget = BUDGET;
            let mut partial = false;
            Turn {
                roots: vec![scan(&root, &mut budget, &mut partial).unwrap()],
                partial,
            }
        };
        let turn = start();
        write("intermediate\n");
        write("final\r\n");
        fs::write(root.join("empty"), "").unwrap();
        let result = turn.finish();
        assert_eq!(result.files.len(), 2);
        let captured = result
            .files
            .iter()
            .find(|f| f.path == path)
            .unwrap()
            .pair
            .as_ref()
            .unwrap();
        assert_eq!(captured.before.as_deref(), Some("dirty\n"));
        assert_eq!(captured.after.as_deref(), Some("final\n"));
        let unchanged = start();
        write("temporary\n");
        write("final\r\n");
        assert!(unchanged.finish().files.is_empty());
        run(&["add", "."]);
        commit();
        let committed = start();
        run(&["mv", path, "renamed.txt"]);
        let files = list(&root).unwrap();
        assert_eq!(files[0].previous_path.as_deref(), Some(path));
        commit();
        assert_eq!(committed.finish().files.len(), 2);
        assert_eq!(captured.after.as_deref(), Some("final\n"));
        assert!(pair(&root, "Untracked", "../outside", None, "added").is_err());
        assert!(disk(&root, ".env").is_err());
        let other = start();
        let overlap = start();
        fs::write(root.join("shell output.txt"), "shell\n").unwrap();
        fs::write(root.join("binary.bin"), [0, 1, 2]).unwrap();
        fs::write(root.join("large.txt"), vec![b'x'; 1024 * 1024 + 1]).unwrap();
        let files = list(&root).unwrap();
        assert_eq!(
            files
                .iter()
                .find(|f| f.path == "shell output.txt")
                .unwrap()
                .additions,
            Some(1)
        );
        let first = other.finish();
        assert_eq!(first.files.len(), 3);
        assert_eq!(first.files.iter().filter(|f| f.error.is_some()).count(), 2);
        fs::write(root.join("shell output.txt"), "later\n").unwrap();
        let second = overlap.finish();
        assert_eq!(
            second
                .files
                .iter()
                .find(|f| f.path == "shell output.txt")
                .unwrap()
                .pair
                .as_ref()
                .unwrap()
                .after
                .as_deref(),
            Some("later\n")
        );
        assert_eq!(
            first
                .files
                .iter()
                .find(|f| f.path == "shell output.txt")
                .unwrap()
                .pair
                .as_ref()
                .unwrap()
                .after
                .as_deref(),
            Some("shell\n")
        );
        fs::remove_dir_all(root).unwrap();
    }
}
