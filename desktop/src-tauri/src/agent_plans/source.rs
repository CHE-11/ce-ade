//! A link owns only its session record. Never archive, create or remove its target.
use super::*;
use crate::{agents::protection, files::normalize_relative, fs_edit};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSource {
    pub path: String,
    pub markdown: String,
}

const MAX_PLAN_BYTES: usize = 256 * 1024;

pub(super) fn relative_path(root: &Path, path: &str) -> Result<String, String> {
    if !root.is_absolute() { return Err("Open a project to attach a plan.".into()); }
    let path = Path::new(path);
    let relative = if path.is_absolute() {
        path.strip_prefix(root).map_err(|_| "Choose a Markdown file inside this project.")?
    } else {
        path
    };
    let relative = normalize_relative(relative.to_str().ok_or("Invalid plan path.")?)?;
    let extension = relative.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase());
    if !matches!(extension.as_deref(), Some("md" | "markdown" | "mdown"))
        || relative.contains(['\r', '\n']) || relative.split('/').any(|s| s.eq_ignore_ascii_case(".git")) {
        return Err("Choose a Markdown file (.md, .markdown or .mdown) in this project.".into());
    }
    let mut target = root.to_owned();
    for part in relative.split('/') {
        target.push(part);
        let meta = target.symlink_metadata().map_err(|_| "Plan not found. Restore the file or clear the plan.")?;
        if linked(&meta) { return Err("Choose the original plan, not a symbolic link or junction.".into()); }
    }
    if !target.is_file() || !protection::readable_tree(root, &target) {
        return Err("The plan is protected, ignored or unavailable. Choose another project Markdown file.".into());
    }
    Ok(relative)
}

// Keep front matter (including another chat's ownership), BOM and line endings out of model edits.
pub(super) fn source(root: &Path, path: &str, change: Option<(&str, &str)>) -> Result<PlanSource, String> {
    let path = relative_path(root, path)?;
    let file = fs_edit::read_text_file(root, &path)?;
    if file.binary || file.too_large || file.text.len() > MAX_PLAN_BYTES {
        return Err("Choose a Markdown text file up to 256 KiB.".into());
    }
    let (yaml, body) = split_front_matter(&file.text);
    if yaml.and_then(|s| serde_yaml::from_str::<Header>(s).ok())
        .is_some_and(|h| h.schema == SCHEMA && h.linked_path.is_some()) {
        return Err("This is a chat link. Choose the original Markdown file instead.".into());
    }
    let current = body.replace("\r\n", "\n");
    if let Some((expected, markdown)) = change {
        let next = markdown.replace("\r\n", "\n");
        if next != current {
            let conflict = "The linked plan changed on disk. Review your edits, then reload the plan.";
            if current != expected.replace("\r\n", "\n") { return Err(conflict.into()); }
            let prefix = &file.text[..file.text.len() - body.len()];
            let text = format!("{prefix}{next}");
            if text.len() > MAX_PLAN_BYTES { return Err("The linked plan exceeds 256 KiB.".into()); }
            let result = fs_edit::write_text_file(root, &path, &text, &file.encoding, &file.eol, Some(file.mtime_ms))?;
            if result.conflict { return Err(conflict.into()); }
        }
        return Ok(PlanSource { path, markdown: next });
    }
    Ok(PlanSource { path, markdown: current })
}

pub(super) fn update_link(root: &Path, agent: &str, session: &str, plan: &StoredPlan, expected: &str) -> Result<(), String> {
    let path = plan.linked_path.as_deref().ok_or("Missing plan link.")?;
    let note = folder(root, false, false)?.join(filename(agent, session, &plan.turn_id));
    let doc = read_document(&note, false).ok_or("Plan detached. Reload the chat before editing.")?;
    if doc.header.agent != agent || doc.header.session_id != session || doc.header.turn_id != plan.turn_id
        || doc.header.linked_path.as_deref() != Some(path) || doc.header.status != Status::Active {
        return Err("Plan link changed. Reload the chat before editing.".into());
    }
    source(root, path, Some((expected, &plan.markdown)))?;
    Ok(())
}
