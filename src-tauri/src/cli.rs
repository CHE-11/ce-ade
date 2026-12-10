use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Folders from a `ce-ade <folder>` launch. `errors` are arguments that are not folders.
#[derive(Default, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOpen {
    pub folders: Vec<String>,
    pub errors: Vec<String>,
}

static PENDING: Mutex<CliOpen> = Mutex::new(CliOpen {
    folders: Vec::new(),
    errors: Vec::new(),
});

fn pending_lock() -> std::sync::MutexGuard<'static, CliOpen> {
    PENDING.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// Queues folders from this process's own command line. The window reads them once it is ready.
pub fn accept_current() {
    let args: Vec<String> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    accept(&args, &cwd);
}

/// Queues folders from a command line. Relative paths resolve against `cwd`.
pub fn accept(args: &[String], cwd: &Path) {
    let open = cli_open_from_args(args, cwd);
    if open.folders.is_empty() && open.errors.is_empty() {
        return;
    }
    let mut pending = pending_lock();
    for folder in open.folders {
        if pending
            .folders
            .iter()
            .any(|existing| same_folder(existing, &folder))
        {
            continue;
        }
        pending.folders.push(folder);
    }
    pending.errors.extend(open.errors);
}

/// Returns every folder queued since the last take.
pub fn take() -> CliOpen {
    std::mem::take(&mut *pending_lock())
}

fn cli_open_from_args(args: &[String], cwd: &Path) -> CliOpen {
    let mut open = CliOpen::default();
    let mut positional = false;
    for arg in args.iter().skip(1) {
        if !positional && arg == "--" {
            positional = true;
            continue;
        }
        if !positional && arg.starts_with('-') {
            continue;
        }
        match resolve_folder(arg, cwd) {
            Ok(path) => {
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

fn resolve_folder(arg: &str, cwd: &Path) -> Result<PathBuf, String> {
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
    if !full.is_dir() {
        return Err(format!("{} is not a folder.", full.display()));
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

#[cfg(test)]
mod tests {
    use super::cli_open_from_args;
    use std::fs;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("ce-ade-cli-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn folder_arguments_resolve_and_skip_flags() {
        let root = scratch("folders");
        let project = root.join("project");
        let odd = root.join("-odd");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&odd).unwrap();
        fs::write(root.join("notes.txt"), "x").unwrap();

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
                "notes.txt".into(),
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
        assert_eq!(open.errors.len(), 2);
        assert!(open.errors[0].contains("is not a folder"));
        assert!(open.errors[1].contains("does not exist"));

        let dot = cli_open_from_args(&["ce-ade".into(), ".".into()], &project);
        assert_eq!(dot.errors, Vec::<String>::new());
        assert_eq!(dot.folders.len(), 1);
        assert!(
            dot.folders[0]
                .eq_ignore_ascii_case(&std::path::absolute(&project).unwrap().to_string_lossy())
        );

        let _ = fs::remove_dir_all(&root);
    }
}
