use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

// Group workspaces are virtual. Never use their manifest directory as a project.
pub fn member_call(
    members: &[PathBuf],
    v: &Value,
    check: &dyn Fn() -> Result<(), String>,
    denied: impl Fn(&Path) -> bool,
) -> Result<Value, String> {
    check()?;
    match v["name"].as_str() {
        Some("workspace.members") => {
            let visible: Vec<_> = members.iter().enumerate()
                .filter(|(_, root)| !denied(root))
                .map(|(index, root)| json!({"index":index,"name":root.file_name().and_then(|n| n.to_str())}))
                .collect();
            return Ok(json!(visible));
        }
        Some("codemode.search" | "codemode.describe") => {
            return describe(super::Mode::ReadOnly, v["args"][0].as_str().unwrap_or(""),
                v["name"] == "codemode.describe");
        }
        _ => {}
    }
    let root = v["member"].as_u64().and_then(|i| usize::try_from(i).ok())
        .and_then(|i| members.get(i))
        .ok_or("Use workspace.members() then workspace.at(index).project or .git")?;
    let valid = || {
        check()?;
        if !root.is_absolute() || root.canonicalize().as_ref().ok() != Some(root)
            || !root.is_dir() || denied(root)
        {
            return Err("Workspace member unavailable or restricted".into());
        }
        Ok(())
    };
    let result = call(super::Mode::ReadOnly, root, v, &valid)?;
    valid()?;
    Ok(result)
}

const METHODS: &[&str] = &[
    "project.graph(operation:string,target?:string,limit?:number,depth?:number): status | symbols | definition | context | callers | callees | references | dependencies | dependents. Use prefix* for symbols, names for incoming calls, paths for imports. Check fresh and truncated. Verify hints with read and search.",
    "project.read(path:string,startLine?:number,count?:number): {path,lines,truncated}",
    "project.readMany(paths:string[]): File[] (up to 8)",
    "project.search(text:string,offset?:number): {items:[{path,line,text}],truncated}",
    "project.list(directory?:string): Page",
    "project.tree(directory?:string): Page",
    "project.glob(pattern:string): Page",
    "project.stat(path:string): {bytes,directory}",
    "git.status(repository?:string): string",
    "git.diff(path:string,repository?:string): string",
    "git.log(repository?:string): string",
    "git.show(path:string,repository?:string): string",
];

const FULL: &[&str] = &[
    "project.create(path:string,text:string)",
    "project.patch(path:string,uniqueText:string,replacement:string)",
    "project.write(path:string,text:string)",
    "git.stage(paths:string[])",
    "git.commit(paths:string[],message:string)",
];
pub fn describe(mode: super::Mode, query: &str, exact: bool) -> Result<Value, String> {
    let q = query.to_lowercase();
    let mut matches: Vec<_> = METHODS
        .iter()
        .chain(FULL.iter().filter(|_| mode == super::Mode::Full))
        .filter(|m| {
            let name = m.split('(').next().unwrap_or_default().to_lowercase();
            if exact {
                name == q
            } else {
                q.split_whitespace().all(|term| name.contains(term) || name=="project.graph" && m.to_lowercase().contains(term))
            }
        })
        .collect();
    matches.sort_by_key(|m| !m.to_lowercase().starts_with(&q));
    Ok(json!(matches))
}

// A nested project may have stricter rules than the enclosing workspace.
pub fn restricted(root: &Path, candidate: &Path, dir: bool) -> bool {
    for base in candidate.ancestors().skip(1) {
        if !base.starts_with(root) {
            return true;
        }
        if base == root || base.join(crate::agent_ignore::RULES).exists() {
            let Some(relative) = candidate.strip_prefix(base).ok().and_then(Path::to_str) else {
                return true;
            };
            if crate::agent_ignore::is_blocked(base, relative, dir) {
                return true;
            }
        }
        if base == root {
            return false;
        }
    }
    true
}

pub fn path(root: &Path, name: &str) -> Result<PathBuf, String> {
    let mut p = root.to_owned();
    if name.is_empty() || name.contains([':', '\\', '\0']) {
        return Err("Use relative paths with /".into());
    }
    for part in name.split('/') {
        if matches!(part, "" | "." | "..")
            || part.eq_ignore_ascii_case(".git")
            || part.ends_with([' ', '.'])
        {
            return Err("Invalid project path".into());
        }
        p.push(part);
        let meta = p.symlink_metadata().map_err(|e| e.to_string())?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("Reparse point".into());
            }
        }
        if meta.is_symlink()
            || !(meta.is_dir() || meta.is_file())
            || restricted(root, &p, meta.is_dir())
        {
            return Err("Restricted path".into());
        }
    }
    let real = p.canonicalize().map_err(|e| e.to_string())?;
    if !real.starts_with(root) || real != p {
        return Err("Noncanonical path".into());
    }
    Ok(real)
}
pub(crate) fn text(p: &Path) -> Result<String, String> {
    let f = fs::File::open(p).map_err(|e| e.to_string())?;
    let mut s = String::new();
    f.take(524289)
        .read_to_string(&mut s)
        .map_err(|_| "Unreadable text")?;
    if s.len() > 524288 || s.contains('\0') {
        return Err("Binary or oversized file".into());
    }
    Ok(s)
}
fn read(root: &Path, name: &str, start: usize, count: usize) -> Result<Value, String> {
    let s = text(&path(root, name)?)?;
    let mut iter = s.lines().skip(start.saturating_sub(1));
    let lines: Vec<_> = iter.by_ref().take(count.min(2000)).collect();
    Ok(json!({"path":name,"lines":lines,"truncated":iter.next().is_some()}))
}
// Replaying graph evidence must never resurrect an old generation or a
// previously authorized source line, even inside a running approval loop.
pub fn replay_read(
    step: &Value,
    call: &Value,
    recovering: bool,
    read: impl FnOnce() -> Result<Value, String>,
) -> Result<Value, String> {
    if step["call"] != *call {
        return Err("Replay diverged".into());
    }
    let graph = call["name"] == "project.graph";
    if recovering || graph {
        let actual = read()?;
        let expected = if graph { &step["result"] } else {
            step.get("expected").unwrap_or(&step["result"])
        };
        if actual != *expected || (graph && actual["available"] == true && actual["fresh"] != true) {
            return Err("Workspace changed during recovery".into());
        }
    }
    Ok(step["result"].clone())
}

fn git_path(text: &str) -> String {
    let text = text.trim();
    if text.len() >= 2 && text.starts_with('"') && text.ends_with('"') {
        text[1..text.len() - 1].replace("\\\"", "\"")
    } else {
        text.to_owned()
    }
}

fn status_paths(line: &str) -> Option<Vec<String>> {
    if line.len() < 4 {
        return None;
    }
    let xy = &line[..2];
    let remainder = line[3..].trim();
    if xy.contains('R') || xy.contains('C') {
        if let Some((previous, next)) = remainder.split_once(" -> ") {
            let previous = git_path(previous);
            let next = git_path(next);
            if previous.is_empty() || next.is_empty() {
                return None;
            }
            return Some(vec![previous, next]);
        }
    }
    let path = git_path(remainder);
    (!path.is_empty()).then_some(vec![path])
}

fn visible_status(project: &Path, repo: &Path, porcelain: &str) -> String {
    let prefix = repo
        .strip_prefix(project)
        .ok()
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        .filter(|rel| !rel.is_empty());
    let mut visible = String::new();
    for line in porcelain.lines() {
        let Some(paths) = status_paths(line) else {
            continue;
        };
        let blocked = paths.iter().any(|path| {
            let relative = match &prefix {
                Some(prefix) => format!("{prefix}/{path}"),
                None => path.replace('\\', "/"),
            };
            restricted(project, &project.join(relative), false)
        });
        if !blocked {
            visible.push_str(line);
            visible.push('\n');
        }
    }
    visible
}

pub fn call(
    mode: super::Mode,
    root: &Path,
    v: &Value,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<Value, String> {
    check()?;
    if mode == super::Mode::Off {
        return Err("Code Mode disabled".into());
    }
    let a = &v["args"];
    let arg = a[0].as_str().unwrap_or("");
    let method = v["name"].as_str().ok_or("Missing method")?;
    match method {
        "codemode.search" | "codemode.describe" => {
            describe(mode, arg, method.ends_with("describe"))
        }
        "project.graph" => crate::code_graph::query::call(root,a,check,|root,p|text(&path(root,p)?)),
        "project.read" => read(
            root,
            arg,
            a[1].as_u64().unwrap_or(1) as usize,
            a[2].as_u64().unwrap_or(500) as usize,
        ),
        "project.readMany" => std::thread::scope(|scope| {
            let paths = a[0]
                .as_array()
                .filter(|p| p.len() <= 8)
                .ok_or("Expected up to eight paths")?;
            let jobs: Vec<_> = paths
                .iter()
                .map(|p| scope.spawn(move || read(root, p.as_str().unwrap_or(""), 1, 500)))
                .collect();
            let mut results = Vec::new();
            for job in jobs {
                results.push(job.join().map_err(|_| "Read failed")??);
            }
            Ok(Value::Array(results))
        }),
        "project.stat" => {
            let m = path(root, arg)?.metadata().map_err(|e| e.to_string())?;
            Ok(json!({"bytes":m.len(),"directory":m.is_dir()}))
        }
        "project.search" | "project.tree" | "project.list" | "project.glob" => {
            let base = if matches!(method, "project.tree" | "project.list") && !arg.is_empty() {
                path(root, arg)?
            } else {
                root.to_owned()
            };
            let mut builder = ignore::WalkBuilder::new(base);
            builder
                .git_global(false)
                .parents(false)
                .sort_by_file_path(|a, b| a.cmp(b))
                .max_depth(Some(if method == "project.list" { 1 } else { 32 }));
            let walk_root = root.to_owned();
            builder.filter_entry(move |entry| {
                if entry.depth() == 0 {
                    return true;
                }
                if entry.path_is_symlink() {
                    return false;
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if !entry.path().symlink_metadata().is_ok_and(|m| m.file_attributes() & 0x400 == 0) {
                        return false;
                    }
                }
                !restricted(&walk_root, entry.path(), entry.file_type().is_some_and(|t| t.is_dir()))
            });
            let mut items = Vec::new();
            let mut offset = a[1].as_u64().unwrap_or(0);
            let mut skipped = 0usize;
            let mut truncated = false;
            let mut glob = ignore::overrides::OverrideBuilder::new(root);
            if method == "project.glob" {
                glob.add(arg).map_err(|e| e.to_string())?;
            }
            let glob = glob.build().map_err(|e| e.to_string())?;
            'walk: for (i, item) in builder.build().skip(1).enumerate() {
                if i % 32 == 0 {
                    check()?;
                }
                if i >= 10000 {
                    truncated = true;
                    break;
                }
                let Ok(item) = item else {
                    skipped += 1;
                    continue;
                };
                let p = item.path();
                let Some(rel) = p.strip_prefix(root).ok().and_then(Path::to_str) else {
                    continue;
                };
                let dir = item.file_type().is_some_and(|t| t.is_dir());
                let name = rel.replace('\\', "/");
                if method == "project.glob" && !glob.matched(p, dir).is_whitelist() {
                    continue;
                }
                if method == "project.search" {
                    if dir {
                        continue;
                    }
                    let Ok(s) = path(root, &name).and_then(|p| text(&p)) else {
                        skipped += 1;
                        continue;
                    };
                    for (n, line) in s.lines().enumerate().filter(|(_, s)| s.contains(arg)) {
                        if offset > 0 {
                            offset -= 1;
                            continue;
                        }
                        if items.len() >= 100 {
                            truncated = true;
                            break 'walk;
                        }
                        items.push(json!({"path":name,"line":n+1,"text":line.chars().take(300).collect::<String>(),"clipped":line.chars().count()>300}));
                    }
                } else {
                    if offset > 0 {
                        offset -= 1;
                        continue;
                    }
                    if items.len() >= 200 {
                        truncated = true;
                        break;
                    }
                    items.push(json!({"path":name,"directory":dir}));
                }
            }
            Ok(json!({"items":items,"skipped":skipped,"truncated":truncated}))
        }
        "git.status" | "git.diff" | "git.log" | "git.show" => {
            let file = matches!(method, "git.diff" | "git.show");
            let repo = match a.get(usize::from(file)) {
                None => "",
                Some(value) => value.as_str().ok_or("Expected relative repository path")?,
            };
            let directory = if repo.is_empty() {
                root.to_owned()
            } else {
                path(root, repo)?
            };
            let dot_git = directory.join(".git");
            if !dot_git.is_dir() || dot_git.is_symlink() {
                return Err("Select a repository root".into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if dot_git
                    .symlink_metadata()
                    .map_err(|e| e.to_string())?
                    .file_attributes()
                    & 0x400
                    != 0
                {
                    return Err("Repository metadata must be local".into());
                }
            }
            if file && !repo.is_empty() {
                path(root, &format!("{repo}/{arg}"))?;
            }
            let project = root;
            let root = directory.as_path();
            let mut args = vec![
                "--no-optional-locks",
                "--literal-pathspecs",
                "-c",
                "core.fsmonitor=false",
            ];
            let spec = format!("HEAD:{arg}");
            match method {
                "git.status" => args.extend(["status", "--porcelain=v1"]),
                "git.log" => args.extend(["log", "-20", "--oneline"]),
                _ => {
                    if !path(root, arg)?.is_file() {
                        return Err("Select one file".into());
                    }
                    if method == "git.diff" {
                        args.extend(["diff", "--no-ext-diff", "--no-textconv", "--", arg])
                    } else {
                        args.extend(["show", "--no-textconv", &spec])
                    }
                }
            }
            let output = super::changes::bounded_git(root, None, &args, check)?;
            if method == "git.status" {
                Ok(Value::String(visible_status(project, root, &output)))
            } else {
                Ok(Value::String(output))
            }
        }
        _ => Err("Unknown or unavailable operation".into()),
    }
}
#[test]
fn denied_paths() {
    let root = std::env::current_dir().unwrap().canonicalize().unwrap();
    for bad in [
        "../file",
        "a/../b",
        "/etc",
        ".git/config",
        "C:/file",
        "a:b",
        "a\\b",
    ] {
        assert!(path(&root, bad).is_err());
    }
}
