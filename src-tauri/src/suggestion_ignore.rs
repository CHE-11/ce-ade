use ignore::gitignore::{Gitignore, GitignoreBuilder};
use crate::ignore_files::SUGGESTION;
use std::path::{Component, Path};

pub const RULES: &str = SUGGESTION.current;

pub fn ignored(root: &Path, relative: &str, always_ignore: &str) -> Result<bool, String> {
    let path = Path::new(relative);
    if relative.is_empty() || path.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("Expected a project-relative file".into());
    }
    Ok(matcher(root, always_ignore)?(path, false))
}

pub fn matcher<'a>(root: &'a Path, always_ignore: &str) -> Result<impl Fn(&Path, bool) -> bool + 'a, String> {
    let global = compile(root, always_ignore, "Always ignore")?;
    let rules = SUGGESTION.read(root)?;
    let disabled = disables_project(&rules);
    let project = compile(root, &rules, RULES)?;
    Ok(move |relative: &Path, folder: bool| {
        let path = root.join(relative);
        disabled || global.matched_path_or_any_parents(&path, folder).is_ignore()
            || project.matched_path_or_any_parents(&path, folder).is_ignore()
    })
}

fn disables_project(rules: &str) -> bool {
    rules.trim_start_matches('\u{feff}').lines().any(|line| line.trim() == "*")
}

pub fn project_disabled(root: &Path) -> Result<bool, String> {
    Ok(disables_project(&SUGGESTION.read(root)?))
}

fn compile(root: &Path, rules: &str, source: &str) -> Result<Gitignore, String> {
    if rules.is_empty() {
        return Ok(Gitignore::empty());
    }
    let mut builder = GitignoreBuilder::new(root);
    builder.case_insensitive(cfg!(windows)).map_err(|e| e.to_string())?;
    for (index, line) in rules.trim_start_matches('\u{feff}').lines().enumerate() {
        builder.add_line(None, line)
            .map_err(|_| format!("Invalid {source} pattern on line {}", index + 1))?;
    }
    builder.build().map_err(|_| format!("Invalid {source} patterns"))
}
