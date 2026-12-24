//! The only MCP server attached to a Swarm specialist. Project membership is
//! supplied by the launcher, never by a tool argument or the worker's cwd.
use crate::app_settings::{McpPair, McpServer};
use crate::{agent_ignore, files, fs_edit, mcp_stdio};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub const MCP_FLAG: &str = "--ce-ade-swarm-reader";
const NAME: &str = "ce-ade-swarm";
const ROOTS: &str = "CE_ADE_SWARM_ROOTS";
const PAGE: usize = 16_000;
const EDIT: &str = "CE_ADE_SWARM_EDIT";
const SOURCE: &str = "CE_ADE_SWARM_SOURCE";

pub fn restrict_source(server: &mut McpServer, project: &str, repo: &Path) {
    server.env.push(McpPair {
        name: SOURCE.into(),
        value: json!([project, repo]).to_string(),
    });
}

pub fn enable_edits(server: &mut McpServer, files: &[String]) {
    server.env.push(McpPair {
        name: EDIT.into(),
        value: json!(files).to_string(),
    });
}

pub fn server(project: &str, always_ask: &[String]) -> Result<Option<McpServer>, String> {
    // Quiet workers cannot ask for access. Test harnesses aren't MCP executables.
    if cfg!(test)
        || always_ask.iter().any(|s| {
            matches!(
                s.trim().to_ascii_lowercase().as_str(),
                "read" | "search" | "mcp" | "read_project" | NAME
            )
        })
    {
        return Ok(None);
    }
    let roots = if crate::all_projects::is_workspace_root(project) {
        crate::all_projects::workspace_roots(project)
    } else {
        vec![PathBuf::from(project)]
    };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(Some(McpServer {
        id: NAME.into(),
        name: NAME.into(),
        command: files::display_path(&exe).display().to_string(),
        args: vec![MCP_FLAG.into()],
        env: vec![McpPair {
            name: ROOTS.into(),
            value: serde_json::to_string(&roots).map_err(|e| e.to_string())?,
        }],
        ..McpServer::default()
    }))
}

pub fn serve() {
    #[cfg(windows)]
    let _marker = crate::usage::mark_mcp("swarm");
    let Ok(raw) = std::env::var(ROOTS) else {
        return;
    };
    let Ok(roots) = serde_json::from_str::<Vec<PathBuf>>(&raw) else {
        return;
    };
    let roots: Vec<_> = roots
        .into_iter()
        .filter(|p| p.is_absolute() && p.is_dir())
        .filter_map(|p| p.canonicalize().ok())
        .collect();
    let source = std::env::var(SOURCE)
        .ok()
        .and_then(|v| serde_json::from_str::<(PathBuf, PathBuf)>(&v).ok());
    let edit = std::env::args()
        .any(|s| s == "--owned-files")
        .then(|| {
            std::env::var(EDIT)
                .ok()
                .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        })
        .flatten()
        .unwrap_or_default();
    let _ = mcp_stdio::run_loop(
        &mut std::io::stdin().lock(),
        &mut std::io::stdout().lock(),
        &mcp_stdio::ServerMeta {
            name: NAME,
            version: "1.0.0",
            instructions: "Inspect project folders and text files without running commands.",
        },
        &|| {
            let mut list = tools();
            if !edit.is_empty() {
                list.as_array_mut().unwrap().push(json!({
                    "name":"edit_owned_file",
                    "description":"Edit one owned worktree source file. Provide unique exact before and replacement after strings. Use empty before for creation or delete=true with the full original before to remove.",
                    "inputSchema":{"type":"object","required":["path","before","after"],"properties":{
                        "path":{"type":"string","enum":edit},"before":{"type":"string"},"after":{"type":"string"},"delete":{"type":"boolean"}}}
                }));
            }
            list
        },
        &|name, args| {
            if name == "edit_owned_file" && roots.len() == 1 && !edit.is_empty() {
                if excluded(
                    source.as_ref(),
                    args["path"].as_str().unwrap_or_default(),
                    false,
                ) {
                    return Err("Excluded by original project".into());
                }
                return crate::agents::swarm::edit_owned(&roots[0], &edit, args);
            }
            scoped_call(&roots, name, args, source.as_ref())
        },
    );
}

fn tools() -> Value {
    json!([{
        "name": "read_project",
        "description": "Call with no arguments to list available projects. Supply a project index to list its root, and a relative path to list a folder or read a text file. Continue with the returned nextOffset if present.",
        "inputSchema": {"type":"object", "additionalProperties":false, "properties":{
            "project":{"type":"integer","minimum":0},
            "path":{"type":"string"},
            "offset":{"type":"integer","minimum":0}
        }}
    }])
}

fn excluded(source: Option<&(PathBuf, PathBuf)>, file: &str, dir: bool) -> bool {
    source.is_some_and(|(project, repo)| {
        let Ok(prefix) = repo.strip_prefix(project) else {
            return true;
        };
        agent_ignore::is_blocked(repo, file, dir)
            || agent_ignore::is_blocked(project, &prefix.join(file).to_string_lossy(), dir)
    })
}

#[cfg(test)]
fn call(roots: &[PathBuf], name: &str, args: &Value) -> Result<Value, String> {
    scoped_call(roots, name, args, None)
}

fn scoped_call(
    roots: &[PathBuf],
    name: &str,
    args: &Value,
    source: Option<&(PathBuf, PathBuf)>,
) -> Result<Value, String> {
    if name != "read_project" {
        return Err("Unknown tool".into());
    }
    if args.get("project").is_none() {
        let projects: Vec<_> = roots
            .iter()
            .enumerate()
            .map(|(project, root)| json!({"project":project, "root":files::display_path(root)}))
            .collect();
        return Ok(json!({"projects":projects}));
    }
    let root = args["project"]
        .as_u64()
        .and_then(|i| usize::try_from(i).ok())
        .and_then(|i| roots.get(i))
        .ok_or("Unknown project index")?;
    let offset = args
        .get("offset")
        .map_or(Some(0), Value::as_u64)
        .and_then(|i| usize::try_from(i).ok())
        .ok_or("Invalid offset")?;
    let path = args["path"].as_str().unwrap_or_default();
    // Directory names in listings include a slash. Accept them verbatim.
    let path = if path.len() > 1 {
        path.strip_suffix(['/', '\\']).unwrap_or(path)
    } else {
        path
    };
    let relative = files::normalize_relative(if path == "." { "" } else { path })?;
    let target = fs_edit::resolve(root, &relative)?;
    // Reject aliases, including junctions into a different member or ignored tree.
    if target != root.join(&relative) {
        return Err("Use a direct project path".into());
    }
    // A project may be nested in another member. Honor both sets of ignores.
    let filters: Vec<_> = roots
        .iter()
        .filter(|r| target.starts_with(r))
        .map(|r| (r, agent_ignore::matcher(r)))
        .collect();
    let blocked = |path: &Path, dir: bool| {
        path.strip_prefix(root)
            .is_ok_and(|p| excluded(source, &p.to_string_lossy(), dir))
            || filters.iter().any(|(r, matches)| {
                let Ok(sub) = path.strip_prefix(r) else {
                    return true;
                };
                sub.components()
                    .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
                    || matches(&sub.to_string_lossy(), dir)
            })
    };
    if blocked(&target, target.is_dir()) {
        return Err("This path is excluded from agent access".into());
    }
    if target.is_dir() {
        let mut entries = Vec::new();
        for entry in std::fs::read_dir(&target)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if (!kind.is_dir() && !kind.is_file()) || blocked(&entry.path(), kind.is_dir()) {
                continue;
            }
            let suffix = if kind.is_dir() { "/" } else { "" };
            entries.push(format!("{}{suffix}", entry.file_name().to_string_lossy()));
        }
        entries.sort();
        let end = offset.saturating_add(200).min(entries.len());
        let page = entries.get(offset..end).ok_or("Invalid directory offset")?;
        return Ok(json!({"entries":page,"nextOffset":(end < entries.len()).then_some(end)}));
    }
    if !target.is_file() {
        return Err("No such regular file".into());
    }
    let file = fs_edit::read_text_file(root, &relative)?;
    if file.binary || file.too_large {
        return Err("Expected a text file within the editor size limit".into());
    }
    let mut chars = file.text.chars().skip(offset);
    let text: String = chars.by_ref().take(PAGE).collect();
    Ok(json!({"text":text,"nextOffset":chars.next().map(|_| offset + PAGE)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new(label: &str) -> Self {
            let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("target")
                .join(format!("reader-{label}-{}", std::process::id()));
            fs::create_dir(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn gitless_members_are_distinct_and_text_pages_preserve_unicode() {
        let temp = Fixture::new("members");
        let roots = [temp.0.join("first"), temp.0.join("second")];
        for root in &roots {
            fs::create_dir_all(root.join("src")).unwrap();
        }
        let file = "src/name.txt";
        fs::write(roots[0].join(file), "first").unwrap();
        fs::write(roots[1].join(file), format!("{}end", "é".repeat(PAGE))).unwrap();
        let read = |args: Value| call(&roots, "read_project", &args).unwrap();
        assert_eq!(read(json!({}))["projects"].as_array().unwrap().len(), 2);
        assert_eq!(read(json!({"project":0}))["entries"], json!(["src/"]));
        assert_eq!(
            read(json!({"project":0,"path":"src/"}))["entries"],
            json!(["name.txt"])
        );
        assert_eq!(read(json!({"project":0,"path":file}))["text"], "first");
        let page = read(json!({"project":1,"path":file}));
        assert_eq!(page["nextOffset"], PAGE);
        assert_eq!(
            read(json!({"project":1,"path":file,"offset":page["nextOffset"]}))["text"],
            "end"
        );
    }

    #[test]
    fn listings_and_direct_reads_respect_member_ignores_and_boundaries() {
        let temp = Fixture::new("scope");
        let root = temp.0.join("member");
        fs::create_dir_all(root.join(".ce-ade").join("ignore")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(crate::agent_ignore::RULES), "hidden.txt\n").unwrap();
        fs::write(root.join("hidden.txt"), "private").unwrap();
        fs::write(root.join("data.bin"), [0, 1, 0, 2]).unwrap();
        fs::write(temp.0.join("outside.txt"), "outside").unwrap();
        let roots = [root.clone()];
        let read = |path: &str| call(&roots, "read_project", &json!({"project":0,"path":path}));
        assert_eq!(
            read("").unwrap()["entries"],
            json!([".ce-ade/", "data.bin"])
        );
        for path in [
            "hidden.txt",
            ".git",
            "../outside.txt",
            r"..\outside.txt",
            "data.bin",
        ] {
            assert!(read(path).is_err(), "{path}");
        }
        assert!(read(&temp.0.to_string_lossy()).is_err());
        assert!(call(&roots, "read_project", &json!({"project":1})).is_err());
        assert!(call(&roots, "write_project", &json!({})).is_err());
        assert!(
            call(
                &[temp.0.clone(), root.clone()],
                "read_project",
                &json!({"project":0,"path":"member/hidden.txt"})
            )
            .is_err()
        );
        #[cfg(unix)]
        let link = std::os::unix::fs::symlink(&temp.0, root.join("link"));
        #[cfg(windows)]
        let link = std::os::windows::fs::symlink_dir(&temp.0, root.join("link"));
        if link.is_ok() {
            assert!(read("link/outside.txt").is_err());
        }
    }
}
