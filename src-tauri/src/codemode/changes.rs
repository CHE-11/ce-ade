use super::project::path;
use crate::{fs_edit, git::command::prepare};
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};

pub fn mutation(name: &str) -> bool {
    matches!(
        name,
        "project.write" | "project.patch" | "project.create" | "git.stage" | "git.commit"
    )
}
pub fn preview(root: &Path, call: &Value) -> Result<Value, String> {
    let args = &call["args"];
    let name = call["name"].as_str().ok_or("Missing name")?;
    if name.starts_with("git.") {
        return git_preview(root, name, args);
    }
    let rel = args[0].as_str().ok_or("Expected path")?;
    let target = root.join(rel);
    let mut before = String::new();
    let mut encoding = "utf-8".to_string();
    let mut eol = "lf".to_string();
    let mut version = None;
    if name == "project.create" {
        let (parent, file) = rel.rsplit_once('/').unwrap_or(("", rel));
        if !parent.is_empty() {
            path(root, parent)?;
        }
        if rel.starts_with('/')
            || rel.contains(['\\', ':', '\0'])
            || file.is_empty()
            || file.ends_with(['.', ' '])
            || file.eq_ignore_ascii_case(".git")
            || target.symlink_metadata().is_ok()
            || super::project::restricted(root, &target, false)
        {
            return Err("Invalid or existing target".into());
        }
    } else {
        path(root, rel)?;
        let file = fs_edit::read_text_file(root, rel)?;
        if file.binary || file.too_large || !file.encoding.starts_with("utf-8") || file.size > 65536
        {
            return Err("Only small UTF-8 files can be edited".into());
        }
        before = file.text;
        encoding = file.encoding;
        eol = file.eol;
        version = Some(file.mtime_ms);
    }
    let text = args[1].as_str().ok_or("Expected text")?;
    let after = if name == "project.patch" {
        if text.is_empty() || before.matches(text).count() != 1 {
            return Err("Patch needs one exact match".into());
        }
        before.replacen(text, args[2].as_str().ok_or("Missing replacement")?, 1)
    } else {
        text.to_string()
    };
    if after.contains('\0') || after.len() > 65536 {
        return Err("Invalid text".into());
    }
    Ok(
        json!({"path":rel,"before":before,"after":after,"encoding":encoding,"eol":eol,"version":version}),
    )
}

pub fn apply(root: &Path, call: &Value, expected: &Value) -> Result<Value, String> {
    if preview(root, call)? != *expected {
        return Err("Preview changed. Review again.".into());
    }
    if expected["head"].is_string() {
        return git_apply(root, expected);
    }
    let rel = expected["path"].as_str().ok_or("Missing path")?;
    let after = expected["after"].as_str().ok_or("Missing text")?;
    if call["name"] == "project.create" {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(root.join(rel))
            .map_err(|e| e.to_string())?;
        f.write_all(after.as_bytes()).map_err(|e| e.to_string())?;
    } else {
        let result = fs_edit::write_text_file(
            root,
            rel,
            after,
            expected["encoding"].as_str().unwrap_or("utf-8"),
            expected["eol"].as_str().unwrap_or("lf"),
            expected["version"].as_u64(),
        )?;
        if result.conflict {
            return Err("File changed".into());
        }
    }
    Ok(json!({"path":rel,"applied":true}))
}

fn git(root: &Path, index: Option<&Path>, args: &[&str]) -> Result<String, String> {
    bounded_git(root, index, args, &|| Ok(()))
}

// Cap each pipe while reading. A large historical blob must never be collected
// in full by the desktop process, even when the current file is tiny.
fn capture(pipe: impl std::io::Read, limit: usize) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    pipe.take(limit as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() > limit {
        return Err("Git result too large".into());
    }
    Ok(bytes)
}

pub fn bounded_git(root: &Path, index: Option<&Path>, args: &[&str], check: &dyn Fn() -> Result<(), String>) -> Result<String, String> {
    use std::time::{Duration, Instant};
    check()?;
    let mut cmd = prepare(
        root,
        &["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"],
        false,
    );
    cmd.env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE");
    if let Some(i) = index {
        cmd.env(
            "GIT_INDEX_FILE",
            i.strip_prefix(root)
                .map_err(|_| "Invalid temporary index")?,
        );
    }
    let mut child = cmd.args(args).spawn().map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().expect("Git stdout piped by prepare");
    let stderr = child.stderr.take().expect("Git stderr piped by prepare");
    let out = std::thread::spawn(move || capture(stdout, 524288));
    let err = std::thread::spawn(move || capture(stderr, 8192));
    let start = Instant::now();
    let status = loop {
        let state = check().and_then(|_| {
            if start.elapsed() >= Duration::from_secs(5) {
                return Err("Git operation timed out".into());
            }
            child.try_wait().map_err(|e| e.to_string())
        });
        match state {
            Ok(Some(status)) if out.is_finished() && err.is_finished() => break status,
            Ok(_) => std::thread::sleep(Duration::from_millis(5)),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        }
    };
    let stdout = out.join().map_err(|_| "Git output unavailable")??;
    let stderr = err.join().map_err(|_| "Git diagnostics unavailable")??;
    if !status.success() {
        return Err(String::from_utf8_lossy(&stderr)
            .chars()
            .take(500)
            .collect());
    }
    String::from_utf8(stdout).map_err(|_| "Invalid Git output".into())
}
fn git_preview(root: &Path, name: &str, args: &Value) -> Result<Value, String> {
    let g = |a: &[&str]| git(root, None, a);
    let dir = root.join(".git");
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if dir.symlink_metadata().map_err(|e| e.to_string())?.file_attributes() & 0x400 != 0 {
            return Err("Repository metadata must be local".into());
        }
    }
    if !dir.is_dir()
        || dir.is_symlink()
        || !g(&["rev-parse", "--show-prefix"])?
            .trim_end_matches(['\r', '\n'])
            .is_empty()
        || [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "rebase-merge",
            "rebase-apply",
            "REVERT_HEAD",
        ]
        .iter()
        .any(|f| dir.join(f).exists())
        || !g(&["ls-files", "-u"])?.is_empty()
    {
        return Err("Select a cleanly merged repository root".into());
    }
    let head = g(&["rev-parse", "HEAD"])?;
    let branch = g(&["symbolic-ref", "HEAD"])?;
    let paths = args[0]
        .as_array()
        .filter(|p| !p.is_empty() && p.len() <= 16)
        .ok_or("Select 1–16 paths")?;
    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let commit = name == "git.commit";
    let message = if commit {
        args[1]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("Missing commit message")?
    } else {
        ""
    };
    for p in paths {
        let rel = p.as_str().ok_or("Expected relative path")?;
        if path(root, rel)?
            .metadata()
            .map_err(|e| e.to_string())?
            .len()
            > 65536
            || !path(root, rel)?.is_file()
            || rel.contains(['\t', '\n', '\r'])
        {
            return Err("Expected regular file".into());
        }
        if !seen.insert(rel.to_lowercase()) {
            return Err("Duplicate target".into());
        }
        for (i, _) in rel.match_indices('/') {
            if !g(&["ls-files", "-z", "--", &rel[..i]])?
                .split('\0')
                .all(|s| s != &rel[..i])
            {
                return Err("Tracked ancestor conflict".into());
            }
        }
        let index = g(&["ls-files", "--stage", "-z", "--", rel])?;
        if !commit && !g(&["diff", "--cached", "--name-only", "--", rel])?.is_empty() {
            return Err("Path already staged. Review the index first.".into());
        }
        let (mode, oid) = if index.is_empty() && !commit {
            if !g(&[
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
                rel,
            ])?
            .eq(&format!("{rel}\0"))
            {
                return Err("Ignored or invalid path".into());
            }
            ("100644", "")
        } else {
            let (info, file) = index.split_once('\t').ok_or("No staged file")?;
            let mut fields = info.split_whitespace();
            let mode = fields.next().ok_or("Missing mode")?;
            if file != format!("{rel}\0") || !matches!(mode, "100644" | "100755") {
                return Err("Index conflict".into());
            }
            (mode, fields.next().ok_or("Missing object")?)
        };
        let blob = if commit {
            oid.to_owned()
        } else {
            g(&["hash-object", "--no-filters", "--", rel])?
                .trim()
                .to_owned()
        };
        let mut diff = vec!["diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
        if commit {
            diff.push("--cached");
            diff.push("HEAD")
        }
        diff.extend(["--", rel]);
        let preview = if index.is_empty() {
            fs::read_to_string(root.join(rel)).map_err(|e| e.to_string())?
        } else {
            g(&diff)?
        };
        if preview.is_empty() || preview.len() > 32768 || preview.contains("Binary files") {
            return Err("No reviewable change".into());
        }
        entries.push(json!({"path":rel,"mode":mode,"blob":blob,"index":index,"diff":preview}));
    }
    Ok(
        json!({"branch":branch.trim(),"head":head.trim(),"message":message,"entries":entries,"commit":commit}),
    )
}
struct Temp(std::path::PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn git_apply(root: &Path, v: &Value) -> Result<Value, String> {
    let dir = root.join(".git");
    let lock = dir.join("index.lock");
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&lock)
        .map_err(|e| e.to_string())?;
    let mut guard = Temp(lock.clone());
    let temp = Temp(dir.join(format!("ce-ade-{}", uuid::Uuid::new_v4())));
    let g = |a: &[&str]| git(root, Some(&temp.0), a);
    let commit = v["commit"] == true;
    let head = v["head"].as_str().ok_or("Missing HEAD")?;
    let branch = v["branch"].as_str().ok_or("Missing branch")?;
    if git(root, None, &["symbolic-ref", "HEAD"])?.trim() != branch
        || git(root, None, &["rev-parse", "HEAD"])?.trim() != head
    {
        return Err("Branch changed".into());
    }
    if commit {
        g(&["read-tree", head])?;
    } else {
        fs::copy(dir.join("index"), &temp.0).map_err(|e| e.to_string())?;
    }
    for entry in v["entries"].as_array().ok_or("Missing entries")? {
        let rel = entry["path"].as_str().ok_or("Missing path")?;
        let blob = entry["blob"].as_str().ok_or("Missing blob")?;
        for (i, _) in rel.match_indices('/') {
            if git(root, None, &["ls-files", "-z", "--", &rel[..i]])?
                .split('\0')
                .any(|s| s == &rel[..i])
            {
                return Err("Tracked ancestor conflict".into());
            }
        }
        if git(root, None, &["ls-files", "--stage", "-z", "--", rel])? != entry["index"] {
            return Err("Index changed".into());
        }
        if !commit && g(&["hash-object", "-w", "--no-filters", "--", rel])?.trim() != blob {
            return Err("Worktree changed".into());
        }
        g(&[
            "update-index",
            "--add",
            "--cacheinfo",
            entry["mode"].as_str().ok_or("Mode")?,
            blob,
            rel,
        ])?;
    }
    if commit {
        let tree = g(&["write-tree"])?;
        let id = g(&[
            "commit-tree",
            tree.trim(),
            "-p",
            head,
            "-m",
            v["message"].as_str().ok_or("Message")?,
        ])?;
        g(&["update-ref", branch, id.trim(), head])?;
        Ok(json!({"commit":id.trim()}))
    } else {
        file.write_all(&fs::read(&temp.0).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        fs::rename(lock, dir.join("index")).map_err(|e| e.to_string())?;
        guard.0.clear();
        Ok(json!({"staged":true}))
    }
}
