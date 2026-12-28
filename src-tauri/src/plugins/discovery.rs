use super::*;
use crate::plugins::manifest::{self,Manifest};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub id: String,
    pub source: String,
    pub revision: String,
    pub skills: Vec<String>,
    pub detected: Vec<String>,
    pub readme: String,
    #[serde(default)]
    pub manifests: Vec<Manifest>,
}

#[path = "local.rs"]
mod local;

pub(crate) async fn local_snapshot(
    source: &str, selected: Vec<String>,
) -> Result<(Preview, Vec<Prepared>), String> {
    let folder = source.strip_prefix("local:").ok_or("Choose a local plugin folder.")?;
    let path = PathBuf::from(folder);
    if !path.is_absolute() || folder.starts_with("//") {
        return Err("Choose a local plugin folder.".into());
    }
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(prefix)) = path.components().next() {
        use std::path::Prefix;
        if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) {
            return Err("Choose a local plugin folder.".into());
        }
    }
    crate::blocking(move || local::snapshot(&path, &selected)).await
}

pub async fn inspect(source: String) -> Result<Preview, String> {
    let (mut preview, _) = local_snapshot(&source, Vec::new()).await?;
    preview.source = source;
    Ok(preview)
}
