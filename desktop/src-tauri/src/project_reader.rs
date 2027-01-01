//! Reads one project for a Codex chat whose sandbox cannot do it safely.
//!
//! The launcher sets the folder. No tool argument can leave it. The daemon still decides about every
//! call, so these limits are the second check for a file and the only one for a list or a search.
use crate::agents::protection::sensitive;
use crate::codemode::{Mode, project};
use crate::{agent_ignore, files, mcp_stdio};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub const MCP_FLAG: &str = "--ce-ade-project-reader";
pub(crate) const NAME: &str = "ce-ade-reader";
const ROOT: &str = "CE_ADE_READER_ROOT";
/// The project a worktree belongs to. Its hidden files stay hidden in the worktree.
const PROJECT: &str = "CE_ADE_READER_PROJECT";
/// JSON array of skill folders this chat may read.
const SKILLS: &str = "CE_ADE_READER_SKILLS";

/// What starts the server, as `(command, args, env)`.
pub(crate) fn command(root: &str, project: Option<&str>, skills: &[String]) -> Result<(String, Value, Value), String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    Ok((
        files::display_path(&exe).display().to_string(),
        json!([MCP_FLAG]),
        json!({ROOT: root, PROJECT: project.unwrap_or(root), SKILLS: serde_json::to_string(skills).unwrap_or_else(|_| "[]".into())}),
    ))
}

pub fn serve() {
    #[cfg(windows)]
    let _marker = crate::usage::mark_mcp("reader");
    let folder = |name: &str| std::env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute())?.canonicalize().ok();
    let (Some(root), Some(project)) = (folder(ROOT), folder(PROJECT)) else { return };
    let skills = std::env::var(SKILLS).ok()
        .and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|path| PathBuf::from(path).canonicalize().ok())
        .collect::<Vec<_>>();
    let _ = mcp_stdio::run_loop(
        &mut std::io::stdin().lock(),
        &mut std::io::stdout(),
        &mcp_stdio::ServerMeta {
            name: NAME,
            version: "1.0.0",
            instructions: "This chat has no shell. Use these tools to list, search and read the project's files. Paths are relative to the project folder. Absolute paths of advertised skill files are also readable.",
        },
        &tools,
        &|name, args| call(&root, &project, &skills, name, args),
    );
}

fn tools() -> Value {
    json!([
        {"name": "list_files", "description": "List one folder of the project. Leave out path for the project folder itself. Ignored files are not shown.",
            "inputSchema": {"type": "object", "additionalProperties": false, "properties": {
                "path": {"type": "string"}, "offset": {"type": "integer", "minimum": 0}}}},
        {"name": "search_files", "description": "Find an exact piece of text in the project's files. Returns the path, line number and line of each match.",
            "inputSchema": {"type": "object", "additionalProperties": false, "required": ["text"], "properties": {
                "text": {"type": "string", "minLength": 1}, "offset": {"type": "integer", "minimum": 0}}}},
        {"name": "read_file", "description": "Read lines of a text file in the project. Reads 500 lines unless count says otherwise, up to 2000.",
            "inputSchema": {"type": "object", "additionalProperties": false, "required": ["path"], "properties": {
                "path": {"type": "string"}, "start_line": {"type": "integer", "minimum": 1}, "count": {"type": "integer", "minimum": 1, "maximum": 2000}}}},
    ])
}

/// The path inside the project, with `/`. Models also send absolute paths.
fn relative(root: &Path, given: &str) -> Result<String, String> {
    let shown = files::display_path(root);
    let path = Path::new(given);
    let inside = if path.is_absolute() {
        path.strip_prefix(&shown).or_else(|_| path.strip_prefix(root)).map_err(|_| "This path is outside the project.")?
    } else {
        path
    };
    let text = inside.to_string_lossy().replace('\\', "/");
    let text = text.strip_prefix("./").unwrap_or(&text).trim_end_matches('/');
    Ok(if text == "." { String::new() } else { text.to_owned() })
}

fn skill_path(skills: &[PathBuf], given: &str) -> Option<PathBuf> {
    let path = Path::new(given);
    if !path.is_absolute() {
        return None;
    }
    let real = path.canonicalize().ok()?;
    if sensitive(&real) {
        return None;
    }
    skills.iter().any(|root| real.starts_with(root)).then_some(real)
}

fn read_skill(path: &Path, start: u64, count: u64) -> Result<Value, String> {
    let text = project::text(path)?;
    let mut lines = text.lines().skip(start.saturating_sub(1) as usize);
    let taken: Vec<_> = lines.by_ref().take(count.min(2000) as usize).collect();
    Ok(json!({"path": files::display_path(path).display().to_string(), "lines": taken, "truncated": lines.next().is_some()}))
}

fn list_skill(path: &Path, offset: u64) -> Result<Value, String> {
    let mut items = Vec::new();
    for entry in path.read_dir().map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let child = entry.path();
        if sensitive(&child) {
            continue;
        }
        let directory = child.is_dir();
        items.push(json!({
            "path": files::display_path(&child).display().to_string(),
            "directory": directory,
        }));
    }
    items.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    let items: Vec<_> = items.into_iter().skip(offset as usize).take(200).collect();
    Ok(json!({"items": items}))
}

fn call(root: &Path, project: &Path, skills: &[PathBuf], name: &str, args: &Value) -> Result<Value, String> {
    let run = |method: &str, args: Value| project::call(Mode::ReadOnly, root, &json!({"name": method, "args": args}), &|| Ok(()));
    let hidden = |path: &str, dir: bool| sensitive(Path::new(path)) || project != root && agent_ignore::is_blocked(project, path, dir);
    let offset = args["offset"].as_u64().unwrap_or(0);
    let visible = |mut found: Value| {
        if let Some(items) = found["items"].as_array_mut() {
            items.retain(|item| !hidden(item["path"].as_str().unwrap_or_default(), item["directory"] == true));
        }
        found
    };
    match name {
        "list_files" => {
            let given = args["path"].as_str().unwrap_or_default();
            if let Some(path) = skill_path(skills, given) {
                if !path.is_dir() {
                    return Err("This skill path is not a folder.".into());
                }
                return list_skill(&path, offset);
            }
            let path = relative(root, given)?;
            if hidden(&path, true) {
                return Err("This folder is hidden from agents.".into());
            }
            run("project.list", json!([path, offset])).map(visible)
        }
        "search_files" => {
            let text = args["text"].as_str().filter(|text| !text.is_empty()).ok_or("Enter the text to search for.")?;
            run("project.search", json!([text, offset])).map(visible)
        }
        "read_file" => {
            let given = args["path"].as_str().unwrap_or_default();
            if let Some(path) = skill_path(skills, given) {
                if !path.is_file() {
                    return Err("This skill path is not a file.".into());
                }
                return read_skill(&path, args["start_line"].as_u64().unwrap_or(1), args["count"].as_u64().unwrap_or(500));
            }
            let path = relative(root, given)?;
            if hidden(&path, false) {
                return Err("This file is hidden from agents.".into());
            }
            run("project.read", json!([path, args["start_line"].as_u64().unwrap_or(1), args["count"].as_u64().unwrap_or(500)]))
        }
        _ => Err("Unknown tool".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn nothing_outside_the_project_or_hidden_comes_back() {
        let dir = std::env::temp_dir().join(format!("ce-ade-reader-{}", uuid::Uuid::new_v4()));
        let make = |path: &str, text: &str| {
            let path = dir.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        make("outside.txt", "needle");
        make("main/.ce-ade/ignore/.agentignore", "private.txt\n");
        for name in ["src/a.txt", "private.txt", "server.pem", ".env"] {
            make(&format!("tree/{name}"), "one\nneedle\n");
        }
        let (root, project) = (dir.join("tree").canonicalize().unwrap(), dir.join("main").canonicalize().unwrap());
        let run = |name: &str, args: Value| call(&root, &project, &[], name, &args);
        let paths = |found: Value| found["items"].as_array().unwrap().iter().map(|item| item["path"].as_str().unwrap().to_owned()).collect::<Vec<_>>();

        assert_eq!(paths(run("list_files", json!({})).unwrap()), ["src"]);
        assert_eq!(paths(run("search_files", json!({"text": "needle"})).unwrap()), ["src/a.txt"]);
        let absolute = files::display_path(&root).join("src").join("a.txt").display().to_string();
        for path in ["src/a.txt", "./src/a.txt", &absolute] {
            assert_eq!(run("read_file", json!({"path": path, "start_line": 2})).unwrap()["lines"], json!(["needle"]), "{path}");
        }
        let outside = files::display_path(&dir).join("outside.txt").display().to_string();
        for path in ["../outside.txt", "src/../../outside.txt", &outside, ".env", "server.pem", "private.txt", ""] {
            assert!(run("read_file", json!({"path": path})).is_err(), "{path}");
        }
        assert!(run("list_files", json!({"path": ".."})).is_err());
        assert!(run("write_file", json!({"path": "src/a.txt"})).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn advertised_skill_files_can_be_read() {
        let dir = std::env::temp_dir().join(format!("ce-ade-reader-skill-{}", uuid::Uuid::new_v4()));
        let make = |path: &str, text: &str| {
            let path = dir.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        make("tree/src/a.txt", "project");
        make("skills/plan-mode/SKILL.md", "Read the plan skill.\n");
        make("outside.txt", "secret");
        let root = dir.join("tree").canonicalize().unwrap();
        let skills = vec![dir.join("skills").canonicalize().unwrap()];
        let skill = files::display_path(&skills[0]).join("plan-mode").join("SKILL.md").display().to_string();
        let outside = files::display_path(&dir).join("outside.txt").display().to_string();
        assert_eq!(call(&root, &root, &skills, "read_file", &json!({"path": skill})).unwrap()["lines"], json!(["Read the plan skill."]));
        assert!(call(&root, &root, &skills, "read_file", &json!({"path": outside})).is_err());
        assert!(call(&root, &root, &[], "read_file", &json!({"path": skill})).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
