use std::path::{Path, PathBuf};
use std::{collections::HashMap, sync::{LazyLock, Mutex}};

/// Local files and folders queued by initial and single-instance launches.
#[derive(Default, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOpen {
    pub folders: Vec<String>,
    pub files: Vec<String>,
    pub errors: Vec<String>,
    pub mode: Option<Mode>,
    #[serde(default)]
    pub forwarded: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode { Agent, Chat, Dashboard, Knowledge, Dumb }

type Pending = HashMap<String, Vec<CliOpen>>;
static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

fn pending_lock() -> std::sync::MutexGuard<'static, Pending> {
    PENDING.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// Queues folders from this process's own command line. The window reads them once it is ready.
pub fn accept_current(label: &str) -> Option<Mode> {
    let args: Vec<String> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    let open = cli_open_from_args(&args, &cwd);
    let mode = open.mode;
    enqueue(label, open);
    mode
}

/// Queues folders from a command line. Relative paths resolve against `cwd`.
pub fn accept(label: &str, args: &[String], cwd: &Path, forwarded: bool) {
    let mut open = cli_open_from_args(args, cwd);
    open.forwarded = forwarded;
    enqueue(label, open);
}

pub fn enqueue(label: &str, open: CliOpen) {
    if open.folders.is_empty() && open.files.is_empty() && open.errors.is_empty() && open.mode.is_none() {
        return;
    }
    pending_lock().entry(label.into()).or_default().push(open);
}

pub fn take(label: &str) -> Vec<CliOpen> {
    pending_lock().remove(label).unwrap_or_default()
}

fn cli_open_from_args(args: &[String], cwd: &Path) -> CliOpen {
    let mut open = CliOpen::default();
    let mut positional = false;
    let mut args = args.iter().skip(1).peekable();
    while let Some(arg) = args.next() {
        if !positional && arg == "--" {
            positional = true;
            continue;
        }
        if !positional && let Some(mode) = dedicated_mode(arg) {
            open.mode = Some(mode);
            continue;
        }
        if !positional && (arg == "--mode" || arg.starts_with("--mode=")) {
            let value = arg.strip_prefix("--mode=").or_else(|| {
                args.next_if(|value| !value.starts_with('-')).map(String::as_str)
            });
            open.mode = match value {
                Some("agent") => Some(Mode::Agent),
                Some("chat") => Some(Mode::Chat),
                Some("knowledge") => Some(Mode::Knowledge),
                Some("dumb") => Some(Mode::Dumb),
                _ => {
                    return CliOpen { errors: vec!["Use --mode agent, --mode chat, --mode knowledge, --agent-mode, --chat-mode, --knowledge-mode or --dumb-mode.".into()], ..Default::default() };
                }
            };
            continue;
        }
        if !positional && arg.starts_with('-') {
            continue;
        }
        match resolve_target(arg, cwd) {
            Ok(path) => {
                if path.is_file() {
                    let text = path.to_string_lossy().into_owned();
                    if !open.files.iter().any(|existing| same_folder(existing, &text)) {
                        open.files.push(text);
                    }
                    continue;
                }
                let text = path.to_string_lossy().into_owned();
                if open
                    .folders
                    .iter()
                    .any(|existing| same_folder(existing, &text))
                {
                    continue;
                }
                open.folders.push(text);
            }
            Err(error) => open.errors.push(error),
        }
    }
    open
}

fn dedicated_mode(arg: &str) -> Option<Mode> {
    match arg {
        "--agent-mode" => Some(Mode::Agent),
        "--chat-mode" => Some(Mode::Chat),
        "--knowledge-mode" => Some(Mode::Knowledge),
        "--dumb-mode" => Some(Mode::Dumb),
        _ => None,
    }
}

fn resolve_target(arg: &str, cwd: &Path) -> Result<PathBuf, String> {
    let raw = PathBuf::from(unquote(arg));
    if raw.as_os_str().is_empty() {
        return Err("Folder path is empty.".into());
    }
    let candidate = if raw.is_absolute() {
        raw
    } else if cwd.as_os_str().is_empty() {
        return Err(format!(
            "Could not resolve \"{arg}\" because the working directory is unknown."
        ));
    } else {
        cwd.join(raw)
    };
    let full = plain_path(
        std::path::absolute(&candidate)
            .map_err(|error| format!("{}: {error}", candidate.display()))?,
    );
    if !full.exists() {
        return Err(format!("{} does not exist.", full.display()));
    }
    if !full.is_dir() && !full.is_file() {
        return Err(format!("{} is not a regular file or folder.", full.display()));
    }
    Ok(full)
}

fn unquote(arg: &str) -> &str {
    let trimmed = arg.trim();
    trimmed
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .unwrap_or(trimmed)
}

fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

fn same_folder(left: &str, right: &str) -> bool {
    #[cfg(windows)]
    {
        Path::new(left)
            .as_os_str()
            .eq_ignore_ascii_case(Path::new(right).as_os_str())
    }
    #[cfg(not(windows))]
    {
        Path::new(left) == Path::new(right)
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentChange {
    previous: String,
    mtime_ms: u64,
    text: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub path: String,
    pub file: crate::fs_edit::TextFile,
}

pub fn document(path: &str, change: Option<DocumentChange>) -> Result<Document, String> {
    use crate::fs_edit::{read_text_file, write_text_file};
    let input = Path::new(path);
    if !input.is_absolute() || !input.is_file() {
        return Err(format!("Cannot open {path}. Locate the file or remove it from recent files."));
    }
    let full = plain_path(input.canonicalize().map_err(|e| e.to_string())?);
    let parent = full.parent().ok_or("Missing parent")?;
    let name = full.file_name().and_then(|n| n.to_str()).ok_or("Invalid file name")?;
    let mut file = read_text_file(parent, name)?;
    if let Some(change) = change {
        if full != input || file.binary || file.too_large || file.text != change.previous
            || file.mtime_ms != change.mtime_ms || change.text.len() > 10 * 1024 * 1024
        {
            return Err("File changed or cannot be saved safely. Review the disk version.".into());
        }
        let saved = write_text_file(parent, name, &change.text, &file.encoding, &file.eol, Some(change.mtime_ms))?;
        if saved.conflict {
            return Err("File changed during save. Review the disk version.".into());
        }
        file = read_text_file(parent, name)?;
    }
    Ok(Document { path: full.to_string_lossy().into_owned(), file })
}

#[cfg(test)]
mod tests {
    use super::{CliOpen, Mode, cli_open_from_args, dedicated_mode, enqueue, take};
    use std::fs;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("ce-ade-cli-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn standalone_save_checks_disk_and_preserves_sibling() {
        let root = scratch("save");
        let path = root.join("notes.md");
        let sibling = root.join("other.md");
        fs::write(&path, "initial").unwrap();
        fs::write(&sibling, "private").unwrap();
        let doc = super::document(path.to_str().unwrap(), None).unwrap();
        let change = || super::DocumentChange {
            previous: "initial".into(), text: "reviewed".into(), mtime_ms: doc.file.mtime_ms,
        };
        assert_eq!(super::document(&doc.path, Some(change())).unwrap().file.text, "reviewed");
        fs::write(&path, "external").unwrap();
        assert!(super::document(&doc.path, Some(change())).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        assert_eq!(fs::read_to_string(&sibling).unwrap(), "private");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn folder_arguments_resolve_and_skip_flags() {
        let root = scratch("folders");
        let project = root.join("project");
        let odd = root.join("-odd");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&odd).unwrap();
        fs::write(root.join("my notes.txt"), "x").unwrap();

        let ignored = cli_open_from_args(
            &[
                "ce-ade.exe".into(),
                "--ce-ade-browser-mcp".into(),
                "-odd".into(),
            ],
            &root,
        );
        assert!(ignored.folders.is_empty());
        assert!(ignored.errors.is_empty());

        let open = cli_open_from_args(
            &[
                "ce-ade.exe".into(),
                "project".into(),
                "project".into(),
                "my notes.txt".into(),
                "\"my notes.txt\"".into(),
                "missing".into(),
                "--".into(),
                "-odd".into(),
            ],
            &root,
        );
        assert_eq!(open.folders.len(), 2);
        assert!(
            open.folders[0]
                .eq_ignore_ascii_case(&std::path::absolute(&project).unwrap().to_string_lossy()),
            "project: {}",
            open.folders[0]
        );
        assert!(
            open.folders[1]
                .eq_ignore_ascii_case(&std::path::absolute(&odd).unwrap().to_string_lossy()),
            "odd: {}",
            open.folders[1]
        );
        assert_eq!(open.files.len(), 1);
        assert!(open.files[0].ends_with("my notes.txt"));
        assert_eq!(open.errors.len(), 1);
        assert!(open.errors[0].contains("does not exist"));

        let dot = cli_open_from_args(&["ce-ade".into(), ".".into()], &project);
        assert_eq!(dot.errors, Vec::<String>::new());
        assert_eq!(dot.folders.len(), 1);
        assert!(
            dot.folders[0]
                .eq_ignore_ascii_case(&std::path::absolute(&project).unwrap().to_string_lossy())
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mode_selects_folder_launch_and_invalid_mode_stops_opening() {
        let cwd = std::env::current_dir().unwrap();
        for (flags, expected) in [
            (vec!["--mode", "chat"], Mode::Chat),
            (vec!["--mode=agent"], Mode::Agent),
            (vec!["--mode", "knowledge"], Mode::Knowledge),
            (vec!["--chat-mode"], Mode::Chat),
            (vec!["--agent-mode"], Mode::Agent),
            (vec!["--knowledge-mode"], Mode::Knowledge),
            (vec!["--dumb-mode"], Mode::Dumb),
        ] {
            let args = ["ce-ade"].into_iter().chain(flags).chain(["."]).map(str::to_owned).collect::<Vec<_>>();
            let open = cli_open_from_args(&args, &cwd);
            assert_eq!(open.mode, Some(expected));
            assert_eq!(open.folders.len(), 1);
            assert!(open.errors.is_empty());
        }
        let args = ["ce-ade", ".", "--mode=invalid"].map(str::to_owned);
        let open = cli_open_from_args(&args, &cwd);
        assert!(open.folders.is_empty());
        assert_eq!(open.errors.len(), 1);
    }

    #[test]
    fn dumb_mode_without_paths_still_opens_a_window() {
        let args = ["ce-ade", "--dumb-mode"].map(str::to_owned);
        let cwd = std::path::Path::new(".");
        enqueue("cli-test-dumb", cli_open_from_args(&args, cwd));
        assert_eq!(take("cli-test-dumb")[0].mode, Some(Mode::Dumb));
        let literal = ["ce-ade", "--", "--dumb-mode"].map(str::to_owned);
        assert_eq!(cli_open_from_args(&literal, cwd).mode, None);
        for flag in ["--chat-mode", "--agent-mode", "--knowledge-mode"] {
            enqueue("cli-test-mode", cli_open_from_args(&["ce-ade".into(), flag.into()], cwd));
            assert_eq!(take("cli-test-mode")[0].mode, dedicated_mode(flag));
        }
    }

    #[test]
    fn queued_launches_keep_their_window_and_mode() {
        enqueue("cli-test-chat", CliOpen { folders: vec!["chat".into()], mode: Some(Mode::Chat), ..Default::default() });
        enqueue("cli-test-agent", CliOpen { folders: vec!["agent".into()], mode: Some(Mode::Agent), ..Default::default() });
        enqueue("cli-test-chat", CliOpen { files: vec!["file.txt".into()], forwarded: true, ..Default::default() });
        assert_eq!(take("cli-test-agent")[0].mode, Some(Mode::Agent));
        let launches = take("cli-test-chat");
        assert_eq!(launches[0].mode, Some(Mode::Chat));
        assert_eq!(launches[1].files, ["file.txt"]);
        assert!(launches[1].forwarded);
        assert!(take("cli-test-chat").is_empty());
    }
}
