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
    let path = PathBuf::from(source.strip_prefix("local:").ok_or("Expected a local folder.")?);
    crate::blocking(move || local::snapshot(&path, &selected)).await
}

pub async fn inspect(source: String) -> Result<Preview, String> {
    if source.starts_with("local:") {
        let (mut preview, _) = local_snapshot(&source, Vec::new()).await?;
        preview.source = source;
        return Ok(preview);
    }
    let SourceKind::Remote(loc) = classify(&source)? else {
        return Err("Enter a GitHub repository.".into());
    };
    let client = http_client()?;
    let (branch, prefix, _) = resolve(&client, &loc).await?;
    let id = format!("{}/{}", loc.owner, loc.repo).to_ascii_lowercase();
    let url = format!(
        "https://api.github.com/repos/{id}/commits/{}",
        encode(&branch)
    );
    let (status, bytes) = get_bytes(&client, &url, true).await?;
    if status != 200 {
        return Err(format!("GitHub could not resolve {branch} ({status})."));
    }
    let commit: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let revision = commit["sha"]
        .as_str()
        .ok_or("Missing commit ID")?
        .to_owned();
    let tree = fetch_tree(&client, &loc.owner, &loc.repo, &revision)
        .await?
        .ok_or("Missing repository tree")?;
    if tree.truncated {
        return Err("GitHub returned an incomplete tree. Choose a smaller repository.".into());
    }
    let mut skills = skill_dirs(&tree.entries, &prefix);
    if let Some(name) = loc.skill {
        skills.retain(|dir| dir_leaf(dir) == name);
    }
    let mut detected = Vec::new();
    for item in &tree.entries {
        if item.kind != "blob" {
            continue;
        }
        let path = item.path.as_str();
        if skip_dir_path(path) || (!prefix.is_empty() && !path.starts_with(&format!("{prefix}/"))) { continue; }
        if manifest::format(path).is_some()
            || path.starts_with("commands/")
            || path.starts_with("agents/")
        {
            detected.push(path.to_string());
        }
    }
    let mut manifests=Vec::new();
    let paths=detected.iter().filter(|path|manifest::format(path).is_some()).take(32).collect::<Vec<_>>();
    for chunk in paths.chunks(4) {
        let files=join_all(chunk.iter().map(|path|download_file(&client,&loc.owner,&loc.repo,&revision,path,false))).await;
        for (path,bytes) in chunk.iter().zip(files){
            if let Some(item)=manifest::parse(path,&bytes.unwrap_or_default()) {manifests.push(item);}
        }
    }
    let mut readme = String::new();
    if let Some(item) = tree
        .entries
        .iter()
        .find(|x| x.path.eq_ignore_ascii_case("readme.md"))
    {
        if let Ok(bytes) =
            download_file(&client, &loc.owner, &loc.repo, &revision, &item.path, false).await
        {
            readme = String::from_utf8_lossy(&bytes)
                .chars()
                .take(48000)
                .collect();
        }
    }
    Ok(Preview {
        id,
        source,
        revision,
        skills,
        detected,
        readme,
        manifests,
    })
}

pub async fn prepare(info: &Preview, selected: &[String]) -> Result<Vec<Prepared>, String> {
    if selected.is_empty() {
        return Ok(Vec::new());
    }
    let ids = if selected == [""] {
        selected.to_vec()
    } else {
        limit_ids(selected)?
    };
    let client = http_client()?;
    let mut loc = parse_shorthand(&info.id)?;
    loc.rev = Some(info.revision.clone());
    let tree = fetch_tree(&client, &loc.owner, &loc.repo, &info.revision)
        .await?
        .ok_or("Missing revision")?;
    let mut items = Vec::new();
    let mut size = 0usize;
    for dir in ids {
        if !info.skills.contains(&dir) {
            return Err("Skill selection changed. Preview again.".into());
        }
        let item = download_one(&client, &loc, &info.revision, &tree, &dir).await?;
        size += item.files.iter().map(|f| f.bytes.len()).sum::<usize>();
        if size > 64 * 1024 * 1024 {
            return Err("Choose fewer skills (64 MiB package limit).".into());
        }
        items.push(item);
    }
    Ok(items)
}
