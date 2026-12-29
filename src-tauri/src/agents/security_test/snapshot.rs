//! One local, bounded snapshot for every role. Never put the patch in the transcript.
use crate::git::command::prepare;
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

#[derive(Debug, Serialize, PartialEq)]
pub(super) struct Snapshot {
    pub branch: String,
    pub base: String,
    pub head: String,
    pub ancestor: String,
    pub files: BTreeSet<String>,
    pub omitted: usize,
    #[serde(skip)]
    pub patch: String,
    #[serde(skip)]
    pub diffs: BTreeMap<String, String>,
}

pub(super) fn read(root: &Path, args: &[&str]) -> Result<String, String> {
    let mut local = vec![
        "--literal-pathspecs",
        "-c",
        "protocol.allow=never",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "diff.autoRefreshIndex=false",
        "-c",
        "core.untrackedCache=false",
    ];
    local.extend_from_slice(args);
    // Git 2.44 lacks --no-lazy-fetch. Deny all transports, including for partial clones.
    let output = prepare(root, &local, false)
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        .output()
        .map_err(|_| "Could not start Git.")?;
    if !output.status.success() {
        return Err(format!(
            "Could not read Git {}. Check the selected repository and local history.",
            args[0]
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(super) fn repository(
    project: &Path,
    checkout: &Path,
    selected: Option<&str>,
) -> Result<PathBuf, String> {
    let project = project
        .canonicalize()
        .map_err(|_| "Project is unavailable.")?;
    let checkout = checkout
        .canonicalize()
        .map_err(|_| "Checkout is unavailable.")?;
    let repo = if checkout != project {
        checkout
    } else if let Some(path) = selected {
        let repo = Path::new(path)
            .canonicalize()
            .map_err(|_| "Select an available repository.")?;
        if !repo.starts_with(&project)
            && !crate::all_projects::workspace_roots(&project.to_string_lossy())
                .iter()
                .filter_map(|p| p.canonicalize().ok())
                .any(|base| repo.starts_with(base))
        {
            return Err("Select a repository in this project.".into());
        }
        repo
    } else {
        project
    };
    if !repo.join(".git").exists() || super::protection::sensitive(&repo) {
        return Err("Select a Git repository before running Security Test.".into());
    }
    Ok(repo)
}

const PER_FILE: usize = 48 * 1024;
const TOTAL: usize = 128 * 1024;

fn unsafe_path(root: &Path, file: &str) -> bool {
    let mut path = root.to_path_buf();
    for part in Path::new(file).components() {
        let std::path::Component::Normal(name) = part else {
            return true;
        };
        path.push(name);
        match path.symlink_metadata() {
            Ok(meta) => {
                if meta.is_symlink() || !(meta.is_dir() || meta.is_file()) {
                    return true;
                }
                #[cfg(windows)]
                if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
                    return true;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(_) => return true,
        }
    }
    false
}

pub(super) fn eligible(root: &Path, original: &Path) -> Result<impl Fn(&str) -> bool, String> {
    let ignored = crate::agent_ignore::matcher(root);
    let inherited = crate::agent_ignore::matcher(original);
    let original_root = original
        .canonicalize()
        .map_err(|_| "Project is unavailable.")?;
    let prefix = root.strip_prefix(original_root).unwrap_or(Path::new(""));
    Ok(move |file: &str| {
        !file.is_empty()
            && !file.contains(['\u{fffd}', ':', '\\'])
            && !file
                .split('/')
                .any(|part| part.eq_ignore_ascii_case(".git"))
            && !super::protection::sensitive(Path::new(file))
            && !unsafe_path(root, file)
            && !ignored(file, false)
            && !inherited(&prefix.join(file).to_string_lossy(), false)
    })
}

pub(super) fn secret_pattern() -> regex::Regex {
    regex::Regex::new(r#"(?i)-----BEGIN [A-Z ]*PRIVATE KEY|(?:password|api[_-]?key|access[_-]?token|secret)["']?\s*[:=]\s*(?:['"][^'"]{6,}|[^\s'"]{6,})|(?:sk-|ghp_|AKIA)[\w-]{16,}"#).unwrap()
}

pub(super) fn capture(
    root: &Path,
    original: &Path,
    check: impl Fn() -> Result<(), String>,
) -> Result<Snapshot, String> {
    let branch = read(root, &["symbolic-ref", "--short", "HEAD"])
        .map_err(|_| "Select a branch before reviewing changes.")?
        .trim()
        .to_string();
    let head = read(root, &["rev-parse", "--verify", "HEAD^{commit}"])
        .map_err(|_| "Security Test requires a branch with a commit.")?
        .trim()
        .to_string();
    let origin = read(root, &["symbolic-ref", "refs/remotes/origin/HEAD"]).ok();
    let base = origin
        .as_deref()
        .map(str::trim)
        .into_iter()
        .chain([
            "refs/remotes/origin/main",
            "refs/heads/main",
            "refs/remotes/origin/master",
            "refs/heads/master",
        ])
        .find(|name| read(root, &["show-ref", "--verify", "--quiet", name]).is_ok())
        .ok_or(
            "No local default branch. Set origin/HEAD or make main or master available locally.",
        )?;
    let ancestor = read(root, &["merge-base", &head, base])
        .map_err(|_| "No shared history with the default branch. Check the local branch history.")?
        .trim()
        .to_string();
    let mut result = Snapshot {
        branch,
        base: base
            .trim_start_matches("refs/remotes/")
            .trim_start_matches("refs/heads/")
            .into(),
        head: head.clone(),
        ancestor: ancestor.clone(),
        files: BTreeSet::new(),
        omitted: 0,
        patch: String::new(),
        diffs: BTreeMap::new(),
    };
    let eligible = eligible(root, original)?;
    let secret = secret_pattern();
    for (label, range) in [
        ("Committed", vec![ancestor.as_str(), head.as_str()]),
        ("Staged", vec!["--cached", head.as_str()]),
        ("Unstaged", vec![]),
        ("Untracked", vec![]),
    ] {
        check()?;
        let untracked = label == "Untracked";
        let diff = [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--ignore-submodules=dirty",
        ];
        let names = if untracked {
            read(root, &["ls-files", "-z", "--others", "--exclude-standard"])?
        } else {
            read(
                root,
                &[&diff[..], &["--name-only", "-z"], &range, &["--"]].concat(),
            )?
        };
        for file in names.split_terminator('\0') {
            check()?;
            // Treat renames as delete + add so both paths pass the policy separately.
            if !eligible(file) || result.patch.len() >= TOTAL || result.files.len() >= 200 {
                result.omitted += 1;
                continue;
            }
            let patch = if untracked {
                let path = root.join(file);
                if !std::fs::metadata(&path)
                    .is_ok_and(|m| m.is_file() && m.len() <= PER_FILE as u64)
                {
                    result.omitted += 1;
                    continue;
                }
                let Ok(content) = std::fs::read_to_string(path) else {
                    result.omitted += 1;
                    continue;
                };
                content
            } else {
                read(root, &[&diff[..], &range, &["--", file]].concat())?
            };
            if patch.contains('\0')
                || patch.contains('\u{fffd}')
                || patch.contains("Binary files ")
                || secret.is_match(&patch)
                || patch.len() > PER_FILE
                || result.patch.len() + patch.len() + file.len() + 32 > TOTAL
            {
                result.omitted += 1;
                continue;
            }
            result.files.insert(file.into());
            let section = format!("\n{label} {file:?}\n{patch}\n");
            result.patch.push_str(&section);
            result
                .diffs
                .entry(file.into())
                .or_default()
                .push_str(&section);
        }
    }
    Ok(result)
}
