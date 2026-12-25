use super::{changes::checked_relative, command::git, diff::ensure_repo};
use serde::Serialize;
use std::{collections::HashMap, fs, io::Read, path::Path};

const LIMIT: u64 = 1024 * 1024;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub previous_path: Option<String>,
    pub scope: String,
    pub status: String,
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
}

#[derive(Serialize, Debug)]
pub struct Pair {
    pub before: Option<String>,
    pub after: Option<String>,
}

pub fn allowed(root: &Path, path: &str) -> bool {
    !path.split('/').any(|part| {
        let s = part.to_ascii_lowercase();
        matches!(
            s.as_str(),
            ".git"
                | ".ssh"
                | ".aws"
                | ".npmrc"
                | ".netrc"
                | ".env"
                | "credentials"
                | "id_rsa"
                | "id_ed25519"
        ) || s.starts_with(".env.")
            || s.ends_with(".pem")
            || s.ends_with(".key")
    }) && !crate::agent_ignore::is_blocked(root, path, false)
}

fn text(bytes: Vec<u8>) -> Result<String, String> {
    if bytes.len() as u64 > LIMIT {
        return Err("File exceeds the 1 MiB preview limit".into());
    }
    if bytes.contains(&0) {
        return Err("Binary file".into());
    }
    String::from_utf8(bytes)
        .map(|s| s.replace("\r\n", "\n"))
        .map_err(|_| "Binary or non-UTF-8 file".into())
}

pub fn disk(root: &Path, path: &str) -> Result<Option<String>, String> {
    if !allowed(root, path) {
        return Err("Excluded file".into());
    }
    let target = root.join(path);
    let meta = match target.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file()
        || !target
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(root.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err("Submodule, link or unsupported file".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(target)
        .and_then(|f| f.take(LIMIT + 1).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    text(bytes).map(Some)
}

pub fn blob(root: &Path, rev: &str, path: &str) -> Result<String, String> {
    if !allowed(root, path) {
        return Err("Excluded file".into());
    }
    let spec = format!("{rev}:{path}");
    let size = git(root, &["cat-file", "-s", &spec])?;
    if size.trim().parse::<u64>().unwrap_or(u64::MAX) > LIMIT {
        return Err("File exceeds the 1 MiB preview limit".into());
    }
    text(super::command::git_stdout(
        root,
        &["cat-file", "blob", &spec],
    )?)
}

fn stats(raw: &str) -> HashMap<&str, (Option<u32>, Option<u32>)> {
    let mut parts = raw.split_terminator('\0');
    let mut counts = HashMap::new();
    while let Some(item) = parts.next() {
        let mut fields = item.splitn(3, '\t');
        let a = fields.next().and_then(|s| s.parse().ok());
        let d = fields.next().and_then(|s| s.parse().ok());
        let Some(mut path) = fields.next() else { break };
        if path.is_empty() {
            parts.next();
            let Some(dest) = parts.next() else { break };
            path = dest;
        }
        counts.insert(path, (a, d));
    }
    counts
}

pub fn list(root: &Path) -> Result<Vec<Entry>, String> {
    ensure_repo(root)?;
    let raw = git(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "-uall",
            "--renames",
        ],
    )?;
    let mut tokens = raw.split_terminator('\0');
    let mut entries = vec![];
    while let Some(record) = tokens.next() {
        let Some(path) = record.get(3..) else {
            continue;
        };
        let xy = &record.as_bytes()[..2];
        let old = if xy.iter().any(|c| matches!(c, b'R' | b'C')) {
            tokens.next()
        } else {
            None
        };
        let conflict = xy.contains(&b'U') || xy == b"AA" || xy == b"DD";
        for (i, &code) in xy.iter().enumerate() {
            if code == b' ' || (i == 1 && (conflict || code == b'?')) {
                continue;
            }
            let scope = if conflict {
                "Conflicts"
            } else if code == b'?' {
                "Untracked"
            } else if i == 0 {
                "Staged"
            } else {
                "Unstaged"
            };
            let status = if conflict {
                "conflict"
            } else {
                match code {
                    b'A' | b'?' => "added",
                    b'D' => "deleted",
                    b'R' => "renamed",
                    b'C' => "copied",
                    _ => "modified",
                }
            };
            entries.push(Entry {
                path: path.into(),
                previous_path: old
                    .filter(|_| matches!(code, b'R' | b'C'))
                    .map(String::from),
                scope: scope.into(),
                status: status.into(),
                additions: None,
                deletions: None,
            });
        }
    }
    for scope in ["Staged", "Unstaged"] {
        if !entries.iter().any(|f| f.scope == scope) {
            continue;
        }
        let mut args = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--numstat",
            "-z",
            "-M",
        ];
        if scope == "Staged" {
            args.push("--cached");
        }
        let raw = git(root, &args)?;
        let counts = stats(&raw);
        for f in entries.iter_mut().filter(|f| f.scope == scope) {
            (f.additions, f.deletions) = counts.get(f.path.as_str()).copied().unwrap_or_default();
        }
    }
    // Count small untracked files without loading the full patch list.
    let mut remaining = 8 * 1024 * 1024;
    for file in entries.iter_mut().filter(|f| f.scope == "Untracked") {
        if remaining == 0 {
            break;
        }
        if let Ok(Some(content)) = disk(root, &file.path) {
            remaining -= content.len().min(remaining);
            file.additions = Some(content.lines().count() as u32);
            file.deletions = Some(0);
        }
    }
    Ok(entries)
}

pub fn pair(
    root: &Path,
    scope: &str,
    path: &str,
    previous: Option<&str>,
    status: &str,
) -> Result<Pair, String> {
    checked_relative(root, path)?;
    let old = previous.unwrap_or(path);
    checked_relative(root, old)?;
    let before = match scope {
        "Untracked" => None,
        "Staged" | "Unstaged" if status == "added" => None,
        "Staged" => Some(blob(root, "HEAD", old)?),
        "Unstaged" => Some(blob(root, "", old)?),
        "Conflicts" => Some(blob(root, ":2", old)?),
        _ => return Err("Unknown comparison".into()),
    };
    let after = if status == "deleted" {
        None
    } else if scope == "Staged" {
        Some(blob(root, "", path)?)
    } else {
        disk(root, path)?
    };
    Ok(Pair { before, after })
}
