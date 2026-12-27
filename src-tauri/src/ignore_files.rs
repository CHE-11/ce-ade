//! Repository ignore file names, in order of increasing precedence.
//! Keep older files readable when opening read-only checkouts or when names collide.

use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;

#[derive(Clone, Copy)]
pub(crate) struct IgnoreFile {
    pub current: &'static str,
    legacy: &'static [&'static str],
}

pub(crate) const AGENT: IgnoreFile = IgnoreFile {
    current: ".ce-ade/ignore/.agentignore",
    legacy: &[".ce-ade/.agent_ignore", ".ce-ade/ignore/agent.ignore"],
};
pub(crate) const STANDARD: IgnoreFile = IgnoreFile {
    current: ".agentignore",
    legacy: &[".ce-ade/.agentignore"],
};
pub(crate) const INDEX: IgnoreFile = IgnoreFile {
    current: ".ce-ade/ignore/.indexignore",
    legacy: &[".ce-ade/.index_ignore", ".ce-ade/ignore/index.ignore"],
};
pub(crate) const SUGGESTION: IgnoreFile = IgnoreFile {
    current: ".ce-ade/ignore/.suggestionignore",
    legacy: &[
        ".ce-ade/.suggestion_ignore",
        ".ce-ade/ignore/suggest.ignore",
        ".ce-ade/ignore/suggestion.ignore",
    ],
};

impl IgnoreFile {
    pub fn paths(self) -> impl Iterator<Item = &'static str> {
        self.legacy.iter().copied().chain([self.current])
    }

    pub fn matches(self, path: &str) -> bool {
        self.paths().any(|name| path.eq_ignore_ascii_case(name))
    }

    /// Read the old names first so explicit exceptions in the current file win.
    pub fn read(self, root: &Path) -> Result<String, String> {
        const LIMIT: u64 = 256 * 1024;
        let mut rules = String::new();
        for name in self.paths() {
            let file = match fs::File::open(root.join(name)) {
                Ok(file) => file,
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                Err(e) => return Err(format!("Cannot open {name}: {e}")),
            };
            let mut text = String::new();
            file.take(LIMIT + 1).read_to_string(&mut text)
                .map_err(|_| format!("Cannot read {name} as UTF-8"))?;
            if text.len() as u64 > LIMIT {
                return Err(format!("{name} exceeds 256 KB"));
            }
            if !rules.is_empty() && !rules.ends_with('\n') {
                rules.push('\n');
            }
            rules.push_str(text.trim_start_matches('\u{feff}'));
        }
        Ok(rules)
    }
}

fn local_directory(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| {
        #[cfg(windows)]
        if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
            return false;
        }
        m.is_dir()
    })
}

/// Run before creating templates and on restored project opens. Never replace
/// an existing destination, even if another window opens the same checkout.
pub(crate) fn migrate(root: &Path) {
    let config = root.join(".ce-ade");
    if !local_directory(&config) {
        return;
    }
    let folder = config.join("ignore");
    for file in [STANDARD, AGENT, INDEX, SUGGESTION] {
        let destination = root.join(file.current);
        if destination.symlink_metadata().is_ok() {
            continue;
        }
        for old in file.legacy.iter().rev() {
            let source = root.join(old);
            if !source.symlink_metadata().is_ok_and(|m| m.is_file()) {
                continue;
            }
            if file.current != STANDARD.current {
                if let Err(e) = fs::create_dir(&folder) {
                    if e.kind() != ErrorKind::AlreadyExists || !local_directory(&folder) {
                        break;
                    }
                }
            }
            // A hard link creates the destination exclusively and preserves
            // every byte and attribute. Both names remain active on failure.
            match fs::hard_link(&source, &destination) {
                Ok(()) => {
                    if let Err(error) = fs::remove_file(&source) {
                        eprintln!("Could not retire {old}: {error}");
                    }
                }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => eprintln!("Could not migrate {old}: {error}"),
            }
            break;
        }
    }
}
