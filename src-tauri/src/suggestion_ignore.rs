use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::io::{ErrorKind, Read};
use std::path::{Component, Path};

pub const RULES: &str = ".ce-ade/.suggestion_ignore";

pub fn ignored(root: &Path, relative: &str, always_ignore: &str) -> Result<bool, String> {
    let path = Path::new(relative);
    if relative.is_empty() || path.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("Expected a project-relative file".into());
    }
    Ok(matcher(root, always_ignore)?(path, false))
}

pub fn matcher<'a>(root: &'a Path, always_ignore: &str) -> Result<impl Fn(&Path, bool) -> bool + 'a, String> {
    let global = compile(root, always_ignore, "Always ignore")?;
    let project = project_rules(root)?;
    Ok(move |relative: &Path, folder: bool| {
        let path = root.join(relative);
        global.matched_path_or_any_parents(&path, folder).is_ignore()
            || project.matched_path_or_any_parents(&path, folder).is_ignore()
    })
}

fn project_rules(root: &Path) -> Result<Gitignore, String> {
    let file = match std::fs::File::open(root.join(RULES)) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Gitignore::empty()),
        Err(_) => return Err("Cannot open .ce-ade/.suggestion_ignore".into()),
    };
    const LIMIT: u64 = 256 * 1024;
    let mut rules = String::new();
    file.take(LIMIT + 1).read_to_string(&mut rules)
        .map_err(|_| "Cannot read .ce-ade/.suggestion_ignore as UTF-8")?;
    if rules.len() as u64 > LIMIT {
        return Err(".ce-ade/.suggestion_ignore exceeds 256 KB".into());
    }
    compile(root, &rules, RULES)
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
