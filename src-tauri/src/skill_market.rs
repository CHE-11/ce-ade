//! Copies skills from skills.sh, GitHub, and other agents' folders into ce-ade.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures::future::join_all;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::files::display_path;
use crate::skills::{
    self, InstallOne, MAX_INSTALL_FILE_BYTES, MAX_INSTALL_FILES, MAX_INSTALL_TOTAL_BYTES,
    MAX_SKILL_FILE_BYTES, NewSkillFile, SKILL_FILE, SkillScope,
};

#[path = "plugins/discovery.rs"]
pub(crate) mod discovery;

const MAX_RESPONSE: usize = 6 * 1024 * 1024;
const MAX_BATCH: usize = 40;
const PREVIEW_CAP: usize = 40;
const LOCAL_CAP: usize = 300;
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "__pycache__",
    "dist",
    "build",
    ".next",
    "target",
    "vendor",
    "coverage",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillMarketHit {
    pub id: String,
    pub name: String,
    pub source: String,
    pub skill_id: String,
    pub installs: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillMarketSkill {
    /// Repo-relative directory, `.` for a repository root, or an absolute path on disk.
    pub id: String,
    pub folder: String,
    pub name: String,
    pub description: String,
    pub origin: String,
    pub files: u32,
    /// Set when the skill cannot be added, or when SKILL.md could not be parsed.
    pub notice: Option<String>,
    pub blocked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillMarketGroup {
    pub platform: String,
    /// `This computer` or `This project`.
    pub place: String,
    pub root: String,
    pub skills: Vec<SkillMarketSkill>,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillMarketPreview {
    /// `remote` or `local`.
    pub kind: String,
    pub label: String,
    pub skills: Vec<SkillMarketSkill>,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledSkill {
    pub folder: String,
    pub name: String,
    pub path: String,
    pub scope: SkillScope,
    pub replaced: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillInstallReport {
    pub installed: Vec<InstalledSkill>,
    pub conflicts: Vec<String>,
    pub errors: Vec<String>,
}

pub(crate) struct Prepared {
    folder: String,
    files: Vec<NewSkillFile>,
    origin: Option<PathBuf>,
    source: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RemoteLoc {
    owner: String,
    repo: String,
    rev: Option<String>,
    tail: String,
    skill: Option<String>,
    blob: bool,
}

enum SourceKind {
    Remote(RemoteLoc),
    Local(PathBuf),
}

struct Place {
    platform: &'static str,
    home: &'static [&'static str],
    project: &'static [&'static str],
}

const PLACES: &[Place] = &[
    Place {
        platform: "Claude",
        home: &[".claude", "skills"],
        project: &[".claude", "skills"],
    },
    Place {
        platform: "Codex",
        home: &[".codex", "skills"],
        project: &[".codex", "skills"],
    },
    Place {
        platform: "Cursor",
        home: &[".cursor", "skills"],
        project: &[".cursor", "skills"],
    },
    Place {
        platform: "Agents",
        home: &[".agents", "skills"],
        project: &[".agents", "skills"],
    },
    Place {
        platform: "Gemini",
        home: &[".gemini", "skills"],
        project: &[".gemini", "skills"],
    },
    Place {
        platform: "Copilot",
        home: &[".copilot", "skills"],
        project: &[".github", "skills"],
    },
];

#[derive(Clone)]
struct TreeItem {
    path: String,
    kind: String,
    size: Option<u64>,
}

#[derive(Clone)]
struct LoadedTree {
    entries: Vec<TreeItem>,
    truncated: bool,
}

#[derive(Deserialize)]
struct TreeItemJson {
    path: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    size: Option<u64>,
}

#[derive(Deserialize)]
struct TreeResponse {
    #[serde(default)]
    tree: Vec<TreeItemJson>,
    #[serde(default)]
    truncated: bool,
}

#[derive(Deserialize)]
struct RepoMeta {
    default_branch: String,
}

#[derive(Deserialize)]
struct ContentItem {
    name: String,
    path: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    size: Option<u64>,
}

#[derive(Deserialize)]
struct SearchBody {
    #[serde(default)]
    skills: Vec<SearchSkill>,
}

#[derive(Deserialize)]
struct SearchSkill {
    #[serde(default)]
    source: String,
    #[serde(rename = "skillId", default)]
    skill_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    installs: u64,
}

struct CacheEntry {
    key: String,
    at: Instant,
    tree: LoadedTree,
}

static TREE_CACHE: Mutex<Vec<CacheEntry>> = Mutex::new(Vec::new());
static BRANCH_CACHE: Mutex<Vec<(String, String, Instant)>> = Mutex::new(Vec::new());

pub async fn search(query: &str) -> Result<Vec<SkillMarketHit>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    if query.chars().count() > 80 {
        return Err("Search for a shorter name.".into());
    }
    let mut url = Url::parse("https://skills.sh/api/search").expect("skills.sh search url");
    url.query_pairs_mut().append_pair("q", query);
    let (status, bytes) = get_bytes(&http_client()?, url.as_str(), false).await?;
    if status != 200 {
        return Err("skills.sh did not return a result list.".into());
    }
    let parsed: SearchBody = serde_json::from_slice(&bytes)
        .map_err(|_| "skills.sh returned an unexpected reply.".to_string())?;
    let mut hits = Vec::new();
    for skill in parsed.skills {
        if !github_source(&skill.source) || skills::check_folder(&skill.skill_id).is_err() {
            continue;
        }
        let name = if skill.name.trim().is_empty() {
            skill.skill_id.clone()
        } else {
            skill.name
        };
        hits.push(SkillMarketHit {
            id: format!("{}/{}", skill.source, skill.skill_id),
            name,
            source: skill.source,
            skill_id: skill.skill_id,
            installs: skill.installs,
        });
        if hits.len() == 30 {
            break;
        }
    }
    Ok(hits)
}

pub async fn preview(source: &str) -> Result<SkillMarketPreview, String> {
    match classify(source)? {
        SourceKind::Local(path) => preview_local(&path),
        SourceKind::Remote(locator) => preview_remote(locator).await,
    }
}

pub fn local_groups(settings: &Path, project: Option<&Path>) -> Vec<SkillMarketGroup> {
    let home = home_dir();
    let mut groups = Vec::new();
    let mut seen = HashSet::new();
    for place in PLACES {
        if let Some(home) = &home {
            push_group(
                &mut groups,
                &mut seen,
                settings,
                project,
                place.platform,
                "This computer",
                &join_rel(home, place.home),
            );
        }
        if let Some(project) = project {
            push_group(
                &mut groups,
                &mut seen,
                settings,
                Some(project),
                place.platform,
                "This project",
                &join_rel(project, place.project),
            );
        }
    }
    groups
}

pub(crate) async fn prepare_remote(
    source: &str,
    ids: &[String],
) -> Result<Vec<Result<Prepared, String>>, String> {
    let SourceKind::Remote(locator) = classify(source)? else {
        return Err("That is a folder on this computer. Add it from On this computer.".into());
    };
    let ids = limit_ids(ids)?;
    let client = http_client()?;
    let (rev, prefix, tree) = resolve(&client, &locator).await?;
    let dirs = locate(&client, &locator, &rev, &prefix, &tree, &ids).await?;
    let mut prepared = Vec::new();
    for dir in dirs {
        let dir = match dir {
            Ok(dir) => dir,
            Err(error) => {
                prepared.push(Err(error));
                continue;
            }
        };
        prepared.push(download_one(&client, &locator, &rev, &tree, &dir).await);
    }
    Ok(prepared)
}

pub(crate) fn prepare_local(paths: &[String]) -> Result<Vec<Result<Prepared, String>>, String> {
    let paths = limit_ids(paths)?;
    Ok(paths
        .into_iter()
        .map(|path| read_local_skill(Path::new(&path)))
        .collect())
}

pub(crate) fn commit(
    settings: &Path,
    project: Option<&Path>,
    scope: SkillScope,
    items: Vec<Result<Prepared, String>>,
    replace: bool,
) -> Result<SkillInstallReport, String> {
    let roots = skills::roots(settings, project)?;
    let dest = skills::root_for(&roots, scope)?;
    let library = (scope != SkillScope::Library).then(|| Path::new(&roots.library));
    commit_to(&dest, library, scope, items, replace)
}

/// Plugins keep their private package layout and never populate the user's Library.
pub(crate) fn commit_plugin(package: &Path, items: Vec<Prepared>) -> Result<SkillInstallReport, String> {
    commit_to(
        &skills::shared_root(package),
        None,
        SkillScope::Always,
        items.into_iter().map(Ok).collect(),
        false,
    )
}

fn commit_to(
    dest: &Path,
    library: Option<&Path>,
    scope: SkillScope,
    items: Vec<Result<Prepared, String>>,
    replace: bool,
) -> Result<SkillInstallReport, String> {
    if items.is_empty() {
        return Err("Choose a skill to add.".into());
    }
    let mut report = SkillInstallReport {
        installed: Vec::new(),
        conflicts: Vec::new(),
        errors: Vec::new(),
    };
    for item in items {
        let prepared = match item {
            Ok(prepared) => prepared,
            Err(error) => {
                report.errors.push(error);
                continue;
            }
        };
        if let Some(origin) = &prepared.origin {
            if overlaps(origin, dest) || library.is_some_and(|root| overlaps(origin, root)) {
                report.errors.push(format!(
                    "\"{}\" is already in that skills folder.",
                    prepared.folder
                ));
                continue;
            }
        }
        if let Some(library) = library {
            match skills::install_skill(
                library, &prepared.folder,
                &prepared.files, &prepared.source, replace,
            ) {
                Ok(InstallOne::Installed { .. }) => {}
                Ok(InstallOne::Conflict { folder }) => {
                    report.conflicts.push(folder);
                    continue;
                }
                Err(error) => {
                    report.errors.push(error);
                    continue;
                }
            }
        }
        match skills::install_skill(
            dest,
            &prepared.folder,
            &prepared.files,
            &prepared.source,
            replace,
        ) {
            Ok(InstallOne::Installed {
                folder,
                path,
                name,
                replaced,
            }) => {
                report.installed.push(InstalledSkill {
                    folder,
                    name,
                    path,
                    scope,
                    replaced,
                });
            }
            Ok(InstallOne::Conflict { folder }) => report.conflicts.push(folder),
            Err(error) => report.errors.push(error),
        }
    }
    Ok(report)
}

fn limit_ids(ids: &[String]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in ids {
        let id = id.trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        out.push(id.to_string());
    }
    if out.is_empty() {
        return Err("Choose a skill to add.".into());
    }
    if out.len() > MAX_BATCH {
        return Err(format!("Add up to {MAX_BATCH} skills at a time."));
    }
    Ok(out)
}

async fn preview_remote(locator: RemoteLoc) -> Result<SkillMarketPreview, String> {
    let client = http_client()?;
    let (rev, prefix, tree) = resolve(&client, &locator).await?;
    let mut dirs = skill_dirs(&tree.entries, &prefix);
    if let Some(skill) = &locator.skill {
        dirs.retain(|dir| dir_leaf(dir) == skill);
    }
    if dirs.is_empty() {
        if let Some(found) =
            find_missing(&client, &locator, &rev, &prefix, locator.skill.as_deref()).await?
        {
            dirs.push(found);
        }
    }
    let mut notice = None;
    if dirs.len() > PREVIEW_CAP {
        dirs.truncate(PREVIEW_CAP);
        notice = Some(format!(
            "Showing the first {PREVIEW_CAP} skills. Paste a link to a folder to see fewer."
        ));
    }
    if dirs.is_empty() {
        let note = match &locator.skill {
            Some(skill) => format!(
                "Could not find a skill named \"{skill}\" in {}/{}.",
                locator.owner, locator.repo
            ),
            None => format!(
                "No {SKILL_FILE} was found in {}/{}.",
                locator.owner, locator.repo
            ),
        };
        return Ok(SkillMarketPreview {
            kind: "remote".into(),
            label: remote_label(&locator, &prefix),
            skills: Vec::new(),
            notice: Some(note),
        });
    }
    let mut skills = Vec::new();
    for chunk in dirs.chunks(6) {
        let jobs = chunk.iter().map(|dir| {
            let client = client.clone();
            let locator = locator.clone();
            let rev = rev.clone();
            let tree = tree.clone();
            let dir = dir.clone();
            async move { describe_remote(&client, &locator, &rev, &tree, &dir).await }
        });
        skills.extend(join_all(jobs).await);
    }
    Ok(SkillMarketPreview {
        kind: "remote".into(),
        label: remote_label(&locator, &prefix),
        skills,
        notice,
    })
}

async fn describe_remote(
    client: &reqwest::Client,
    locator: &RemoteLoc,
    rev: &str,
    tree: &LoadedTree,
    dir: &str,
) -> SkillMarketSkill {
    let folder = folder_name(dir, &locator.repo).unwrap_or_else(|_| "skill".into());
    let id = if dir.is_empty() {
        ".".into()
    } else {
        dir.to_string()
    };
    let origin = if dir.is_empty() {
        format!("{}/{}", locator.owner, locator.repo)
    } else {
        format!("{}/{}/{}", locator.owner, locator.repo, dir)
    };
    let (files, notice, blocked) = if tree.truncated {
        (0, None, false)
    } else {
        match files_for(&tree.entries, dir) {
            Ok(files) => (files.len() as u32, None, false),
            Err(error) => (0, Some(error), true),
        }
    };
    let mut name = folder.clone();
    let mut description = String::new();
    let skill_path = if dir.is_empty() {
        SKILL_FILE.to_string()
    } else {
        format!("{dir}/{SKILL_FILE}")
    };
    if let Ok(bytes) = download_file(
        client,
        &locator.owner,
        &locator.repo,
        rev,
        &skill_path,
        true,
    )
    .await
    {
        if let Some((text, _)) = crate::fs_edit::decode(&bytes) {
            if let Ok(parsed) = skills::parse_skill_file(&text) {
                if !parsed.name.is_empty() {
                    name = parsed.name;
                }
                description = parsed.description;
            }
        }
    }
    SkillMarketSkill {
        id,
        folder,
        name,
        description,
        origin,
        files,
        notice,
        blocked,
    }
}

async fn download_file(
    client: &reqwest::Client,
    owner: &str,
    repo: &str,
    rev: &str,
    path: &str,
    skill_md: bool,
) -> Result<Vec<u8>, String> {
    let url = raw_url(owner, repo, rev, path);
    let (status, bytes) = get_bytes(client, &url, false).await?;
    if status == 403 || status == 429 {
        return Err(github_message(
            status,
            &String::from_utf8_lossy(&bytes),
            path,
        ));
    }
    if status != 200 {
        return Err(format!("GitHub could not download {path}."));
    }
    let limit = if skill_md {
        MAX_SKILL_FILE_BYTES
    } else {
        MAX_INSTALL_FILE_BYTES
    };
    if bytes.len() as u64 > limit {
        return Err(format!("\"{path}\" is too large to add."));
    }
    Ok(bytes)
}

async fn download_one(
    client: &reqwest::Client,
    locator: &RemoteLoc,
    rev: &str,
    tree: &LoadedTree,
    dir: &str,
) -> Result<Prepared, String> {
    let folder = folder_name(dir, &locator.repo)?;
    let listed = if tree.truncated {
        walk_contents(client, &locator.owner, &locator.repo, rev, dir).await?
    } else {
        files_for(&tree.entries, dir)?
    };
    let mut files = Vec::with_capacity(listed.len());
    for chunk in listed.chunks(6) {
        let jobs = chunk.iter().map(|(rel, _)| {
            let repo_path = if dir.is_empty() {
                rel.clone()
            } else {
                format!("{dir}/{rel}")
            };
            let client = client.clone();
            let owner = locator.owner.clone();
            let repo = locator.repo.clone();
            let rev = rev.to_string();
            let rel = rel.clone();
            async move {
                let bytes =
                    download_file(&client, &owner, &repo, &rev, &repo_path, rel == SKILL_FILE)
                        .await?;
                Ok::<_, String>(NewSkillFile { path: rel, bytes })
            }
        });
        for file in join_all(jobs).await {
            files.push(file?);
        }
    }
    let source = format!(
        "https://github.com/{}/{}/tree/{rev}",
        locator.owner, locator.repo
    );
    let source = if dir.is_empty() {
        source
    } else {
        format!("{source}/{dir}")
    };
    Ok(Prepared {
        folder,
        files,
        origin: None,
        source,
    })
}

async fn locate(
    client: &reqwest::Client,
    locator: &RemoteLoc,
    rev: &str,
    prefix: &str,
    tree: &LoadedTree,
    ids: &[String],
) -> Result<Vec<Result<String, String>>, String> {
    let dirs = skill_dirs(&tree.entries, prefix);
    let mut resolved = Vec::new();
    for id in ids {
        if id == "." {
            if dirs.iter().any(|dir| dir.is_empty()) {
                resolved.push(Ok(String::new()));
            } else {
                resolved.push(Err(format!(
                    "{}/{} has no {SKILL_FILE} at its root.",
                    locator.owner, locator.repo
                )));
            }
            continue;
        }
        if id.contains('/') {
            if dirs.iter().any(|dir| dir == id)
                || (tree.truncated
                    && probe_file(client, locator, rev, &format!("{id}/{SKILL_FILE}")).await?)
            {
                resolved.push(Ok(id.clone()));
            } else {
                resolved.push(Err(format!("Could not find a skill at {id}.")));
            }
            continue;
        }
        if let Some(dir) = dirs
            .iter()
            .filter(|dir| dir_leaf(dir) == id)
            .min_by_key(|dir| dir.matches('/').count())
        {
            resolved.push(Ok(dir.clone()));
            continue;
        }
        if let Some(found) = find_missing(client, locator, rev, prefix, Some(id)).await? {
            resolved.push(Ok(found));
        } else {
            resolved.push(Err(format!(
                "Could not find a skill named \"{id}\" in {}/{}.",
                locator.owner, locator.repo
            )));
        }
    }
    Ok(resolved)
}

async fn find_missing(
    client: &reqwest::Client,
    locator: &RemoteLoc,
    rev: &str,
    prefix: &str,
    skill: Option<&str>,
) -> Result<Option<String>, String> {
    let mut candidates = Vec::new();
    if let Some(skill) = skill {
        if !prefix.is_empty() {
            candidates.push(format!("{prefix}/{skill}"));
            if dir_leaf(prefix) == skill {
                candidates.push(prefix.to_string());
            }
        }
        candidates.push(skill.to_string());
        for root in [
            ".claude/skills",
            ".agents/skills",
            ".cursor/skills",
            ".codex/skills",
            ".github/skills",
            "skills",
        ] {
            candidates.push(format!("{root}/{skill}"));
        }
    } else if !prefix.is_empty() {
        candidates.push(prefix.to_string());
    }
    candidates.sort();
    candidates.dedup();
    for dir in candidates {
        if probe_file(client, locator, rev, &format!("{dir}/{SKILL_FILE}")).await? {
            return Ok(Some(dir));
        }
    }
    Ok(None)
}

async fn probe_file(
    client: &reqwest::Client,
    locator: &RemoteLoc,
    rev: &str,
    path: &str,
) -> Result<bool, String> {
    let url = raw_url(&locator.owner, &locator.repo, rev, path);
    let (status, bytes) = get_bytes(client, &url, false).await?;
    if status == 200 {
        return Ok(true);
    }
    if status == 403 || status == 429 {
        return Err(github_message(
            status,
            &String::from_utf8_lossy(&bytes),
            path,
        ));
    }
    Ok(false)
}

async fn resolve(
    client: &reqwest::Client,
    locator: &RemoteLoc,
) -> Result<(String, String, LoadedTree), String> {
    let branch = default_branch(client, &locator.owner, &locator.repo).await?;
    let candidates = rev_candidates(&branch, locator.rev.as_deref(), &locator.tail);
    let mut saw_tree = false;
    let mut truncated: Option<(String, String, LoadedTree)> = None;
    for (rev, path) in &candidates {
        let Some(tree) = fetch_tree(client, &locator.owner, &locator.repo, rev).await? else {
            continue;
        };
        saw_tree = true;
        if path.is_empty() || path_exists(&tree, path) {
            let path = normalize_skill_path(path, locator.blob)?;
            return Ok((rev.clone(), path, tree));
        }
        if tree.truncated
            && truncated
                .as_ref()
                .is_none_or(|(old, _, _)| rev.len() > old.len())
        {
            truncated = Some((rev.clone(), path.clone(), tree));
        }
    }
    if let Some((rev, path, tree)) = truncated {
        let path = normalize_skill_path(&path, locator.blob)?;
        return Ok((rev, path, tree));
    }
    if saw_tree {
        return Err(format!(
            "That folder is not in {}/{}.",
            locator.owner, locator.repo
        ));
    }
    Err(format!(
        "GitHub could not find {}/{}.",
        locator.owner, locator.repo
    ))
}

fn normalize_skill_path(path: &str, blob: bool) -> Result<String, String> {
    let path = path.trim_matches('/');
    if path == SKILL_FILE || path.ends_with(&format!("/{SKILL_FILE}")) {
        return Ok(parent_dir(path));
    }
    if blob {
        return Err(format!(
            "Paste a link to a {SKILL_FILE} file or to a skill folder."
        ));
    }
    Ok(path.to_string())
}

fn path_exists(tree: &LoadedTree, path: &str) -> bool {
    let path = path.trim_matches('/');
    tree.entries
        .iter()
        .any(|entry| entry.path == path || entry.path.starts_with(&format!("{path}/")))
}

async fn default_branch(
    client: &reqwest::Client,
    owner: &str,
    repo: &str,
) -> Result<String, String> {
    let key = format!("{owner}/{repo}");
    if let Some(branch) = cached_branch(&key) {
        return Ok(branch);
    }
    let url = format!("https://api.github.com/repos/{owner}/{repo}");
    let (status, bytes) = get_bytes(client, &url, true).await?;
    if status != 200 {
        return Err(github_message(
            status,
            &String::from_utf8_lossy(&bytes),
            &key,
        ));
    }
    let meta: RepoMeta = serde_json::from_slice(&bytes)
        .map_err(|_| format!("GitHub returned an unexpected reply for {key}."))?;
    if meta.default_branch.is_empty() {
        return Err(format!("{key} has no default branch."));
    }
    store_branch(key, meta.default_branch.clone());
    Ok(meta.default_branch)
}

async fn fetch_tree(
    client: &reqwest::Client,
    owner: &str,
    repo: &str,
    rev: &str,
) -> Result<Option<LoadedTree>, String> {
    let key = format!("{owner}/{repo}\u{0}{rev}");
    if let Some(tree) = cached_tree(&key) {
        return Ok(Some(tree));
    }
    let url = format!(
        "https://api.github.com/repos/{owner}/{repo}/git/trees/{}?recursive=1",
        encode(rev)
    );
    let (status, bytes) = get_bytes(client, &url, true).await?;
    if status == 404 {
        return Ok(None);
    }
    if status != 200 {
        return Err(github_message(
            status,
            &String::from_utf8_lossy(&bytes),
            &format!("{owner}/{repo}@{rev}"),
        ));
    }
    let parsed: TreeResponse = serde_json::from_slice(&bytes)
        .map_err(|_| format!("GitHub returned an unexpected file list for {owner}/{repo}."))?;
    let tree = LoadedTree {
        entries: parsed
            .tree
            .into_iter()
            .map(|item| TreeItem {
                path: item.path.replace('\\', "/"),
                kind: item.kind,
                size: item.size,
            })
            .collect(),
        truncated: parsed.truncated,
    };
    store_tree(key, tree.clone());
    Ok(Some(tree))
}

async fn walk_contents(
    client: &reqwest::Client,
    owner: &str,
    repo: &str,
    rev: &str,
    dir: &str,
) -> Result<Vec<(String, u64)>, String> {
    let mut files = Vec::new();
    let mut total = 0u64;
    let mut stack = vec![dir.to_string()];
    let mut walks = 0u32;
    while let Some(current) = stack.pop() {
        walks += 1;
        if walks > 40 {
            return Err("This skill has too many folders to add.".into());
        }
        for item in fetch_contents(client, owner, repo, rev, &current).await? {
            if item.kind == "dir" {
                if skip_dir(&item.name) {
                    continue;
                }
                stack.push(item.path.replace('\\', "/"));
                continue;
            }
            if item.kind != "file" {
                continue;
            }
            let path = item.path.replace('\\', "/");
            let rel = if dir.is_empty() {
                path
            } else if let Some(rest) = path.strip_prefix(&format!("{dir}/")) {
                rest.to_string()
            } else {
                continue;
            };
            push_file(&mut files, &mut total, rel, item.size.unwrap_or(0))?;
        }
    }
    if !files.iter().any(|(rel, _)| rel == SKILL_FILE) {
        return Err(format!("This skill has no {SKILL_FILE}."));
    }
    Ok(files)
}

async fn fetch_contents(
    client: &reqwest::Client,
    owner: &str,
    repo: &str,
    rev: &str,
    dir: &str,
) -> Result<Vec<ContentItem>, String> {
    let url = contents_url(owner, repo, rev, dir);
    let (status, bytes) = get_bytes(client, &url, true).await?;
    if status != 200 {
        return Err(github_message(
            status,
            &String::from_utf8_lossy(&bytes),
            &format!("{owner}/{repo}/{dir}"),
        ));
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| format!("GitHub returned an unexpected folder listing for {dir}."))
}

fn files_for(entries: &[TreeItem], dir: &str) -> Result<Vec<(String, u64)>, String> {
    let mut files = Vec::new();
    let mut total = 0u64;
    for entry in entries {
        if entry.kind != "blob" {
            continue;
        }
        let rel = if dir.is_empty() {
            entry.path.clone()
        } else if let Some(rest) = entry.path.strip_prefix(&format!("{dir}/")) {
            rest.to_string()
        } else {
            continue;
        };
        if rel.is_empty() || skip_dir_path(&rel) || skills::skill_relative(&rel).is_err() {
            continue;
        }
        push_file(&mut files, &mut total, rel, entry.size.unwrap_or(0))?;
    }
    if !files.iter().any(|(rel, _)| rel == SKILL_FILE) {
        return Err(format!("This skill has no {SKILL_FILE}."));
    }
    Ok(files)
}

fn push_file(
    files: &mut Vec<(String, u64)>,
    total: &mut u64,
    rel: String,
    size: u64,
) -> Result<(), String> {
    let limit = if rel == SKILL_FILE {
        MAX_SKILL_FILE_BYTES
    } else {
        MAX_INSTALL_FILE_BYTES
    };
    if size > limit {
        return Err(format!("\"{rel}\" is too large to add."));
    }
    if files.len() >= MAX_INSTALL_FILES {
        return Err(format!(
            "This skill has more than {MAX_INSTALL_FILES} files, so it was not added."
        ));
    }
    *total += size;
    if *total > MAX_INSTALL_TOTAL_BYTES {
        return Err(format!(
            "This skill is larger than {} MB, so it was not added.",
            MAX_INSTALL_TOTAL_BYTES / (1024 * 1024)
        ));
    }
    files.push((rel, size));
    Ok(())
}

fn skill_dirs(entries: &[TreeItem], prefix: &str) -> Vec<String> {
    let prefix = prefix.trim_matches('/');
    let mut dirs = Vec::new();
    for entry in entries {
        if entry.kind != "blob" || skip_dir_path(&entry.path) {
            continue;
        }
        let Some(dir) = skill_dir_of(&entry.path) else {
            continue;
        };
        if !prefix.is_empty()
            && dir != prefix
            && !dir.starts_with(&format!("{prefix}/"))
            && entry.path != prefix
        {
            continue;
        }
        dirs.push(dir);
    }
    dirs.sort();
    dirs.dedup();
    prune_nested(&mut dirs);
    dirs
}

fn skill_dir_of(path: &str) -> Option<String> {
    if path == SKILL_FILE {
        return Some(String::new());
    }
    path.strip_suffix(&format!("/{SKILL_FILE}"))
        .map(str::to_string)
}

fn prune_nested(dirs: &mut Vec<String>) {
    let snapshot = dirs.clone();
    dirs.retain(|dir| {
        let wraps_another = snapshot
            .iter()
            .any(|other| other != dir && inside(other, dir) && !support_child(dir, other));
        if wraps_another {
            return false;
        }
        !snapshot
            .iter()
            .any(|other| other != dir && inside(dir, other) && support_child(other, dir))
    });
}

fn inside(inner: &str, outer: &str) -> bool {
    if outer.is_empty() {
        return !inner.is_empty();
    }
    inner.starts_with(&format!("{outer}/"))
}

fn support_child(outer: &str, inner: &str) -> bool {
    let rel = if outer.is_empty() {
        inner
    } else {
        inner.strip_prefix(&format!("{outer}/")).unwrap_or(inner)
    };
    matches!(
        rel.split('/').next().unwrap_or(""),
        "references" | "scripts" | "assets" | "examples" | "templates" | "docs" | "agents"
    )
}

fn rev_candidates(
    default_branch: &str,
    explicit: Option<&str>,
    tail: &str,
) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Some(rev) = explicit {
        out.push((rev.to_string(), tail.to_string()));
        return out;
    }
    let tail = tail.trim_matches('/');
    if tail.is_empty() {
        out.push((default_branch.to_string(), String::new()));
        return out;
    }
    if tail == default_branch {
        out.push((default_branch.to_string(), String::new()));
    } else if let Some(rest) = tail.strip_prefix(&format!("{default_branch}/")) {
        out.push((default_branch.to_string(), rest.to_string()));
    }
    let parts: Vec<&str> = tail.split('/').filter(|part| !part.is_empty()).collect();
    for index in 1..=parts.len().min(4) {
        out.push((parts[..index].join("/"), parts[index..].join("/")));
    }
    out.sort();
    out.dedup();
    // Prefer the default branch, then the shortest revision, so `main/skills/foo` resolves before `main/skills`.
    out.sort_by_key(|(rev, path)| (rev != default_branch, rev.matches('/').count(), path.len()));
    out
}

fn preview_local(path: &Path) -> Result<SkillMarketPreview, String> {
    if !path.exists() {
        return Err(format!("{} was not found.", display_path(path).display()));
    }
    let path = path
        .canonicalize()
        .map_err(|error| format!("Could not open {}: {error}", display_path(path).display()))?;
    let shown = display_path(&path).display().to_string();
    let (skills, truncated) = if path.join(SKILL_FILE).is_file() {
        (vec![summarize(&path)], false)
    } else {
        scan_skills(&path)
    };
    if skills.is_empty() {
        return Err(format!("{shown} has no {SKILL_FILE}."));
    }
    Ok(SkillMarketPreview {
        kind: "local".into(),
        label: shown,
        skills,
        notice: truncated.then(|| format!("Showing the first {LOCAL_CAP} skills.")),
    })
}

fn read_local_skill(path: &Path) -> Result<Prepared, String> {
    if !path.exists() {
        return Err(format!("{} was not found.", display_path(path).display()));
    }
    let path = path
        .canonicalize()
        .map_err(|error| format!("Could not open {}: {error}", display_path(path).display()))?;
    if !path.join(SKILL_FILE).is_file() {
        return Err(format!(
            "{} has no {SKILL_FILE}.",
            display_path(&path).display()
        ));
    }
    let folder = folder_name(
        &path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        "skill",
    )?;
    let mut files = Vec::new();
    let mut total = 0u64;
    let mut seen = HashSet::new();
    read_disk(&path, &path, &mut files, &mut total, &mut seen)?;
    if !files.iter().any(|file| file.path == SKILL_FILE) {
        return Err(format!(
            "{} has no {SKILL_FILE}.",
            display_path(&path).display()
        ));
    }
    Ok(Prepared {
        folder,
        files,
        source: display_path(&path).display().to_string(),
        origin: Some(path),
    })
}

fn read_disk(
    root: &Path,
    dir: &Path,
    files: &mut Vec<NewSkillFile>,
    total: &mut u64,
    seen: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let meta = fs::symlink_metadata(dir)
        .map_err(|error| format!("Could not open {}: {error}", display_path(dir).display()))?;
    if meta.file_type().is_symlink() {
        let target = dir
            .canonicalize()
            .map_err(|error| format!("Could not open {}: {error}", display_path(dir).display()))?;
        let root_canon = root
            .canonicalize()
            .map_err(|error| format!("Could not open {}: {error}", display_path(root).display()))?;
        if !target.starts_with(&root_canon) {
            return Ok(());
        }
    }
    if dir.is_dir() {
        let canonical = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
        if !seen.insert(canonical) {
            return Ok(());
        }
        let read = fs::read_dir(dir)
            .map_err(|error| format!("Could not read {}: {error}", display_path(dir).display()))?;
        for item in read {
            let item = item.map_err(|error| {
                format!("Could not read {}: {error}", display_path(dir).display())
            })?;
            let name = item.file_name().to_string_lossy().into_owned();
            if skip_dir(&name) {
                continue;
            }
            read_disk(root, &item.path(), files, total, seen)?;
        }
        return Ok(());
    }
    if !meta.is_file() && !dir.is_file() {
        return Ok(());
    }
    let rel = dir
        .strip_prefix(root)
        .map_err(|_| format!("{} is outside the skill.", display_path(dir).display()))?;
    let rel = rel.to_string_lossy().replace('\\', "/");
    skills::skill_relative(&rel)?;
    let len = meta.len();
    let limit = if rel == SKILL_FILE {
        MAX_SKILL_FILE_BYTES
    } else {
        MAX_INSTALL_FILE_BYTES
    };
    if len > limit {
        return Err(format!("\"{rel}\" is too large to add."));
    }
    if files.len() >= MAX_INSTALL_FILES {
        return Err(format!(
            "This skill has more than {MAX_INSTALL_FILES} files, so it was not added."
        ));
    }
    *total += len;
    if *total > MAX_INSTALL_TOTAL_BYTES {
        return Err(format!(
            "This skill is larger than {} MB, so it was not added.",
            MAX_INSTALL_TOTAL_BYTES / (1024 * 1024)
        ));
    }
    let bytes = fs::read(dir)
        .map_err(|error| format!("Could not read {}: {error}", display_path(dir).display()))?;
    files.push(NewSkillFile { path: rel, bytes });
    Ok(())
}

fn push_group(
    groups: &mut Vec<SkillMarketGroup>,
    seen: &mut HashSet<PathBuf>,
    settings: &Path,
    project: Option<&Path>,
    platform: &str,
    place: &str,
    root: &Path,
) {
    if !root.is_dir() || is_managed_root(root, settings, project) {
        return;
    }
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    if !seen.insert(canonical) {
        return;
    }
    let (mut skills, truncated) = scan_skills(root);
    skills.retain(|skill| {
        let path = PathBuf::from(&skill.id);
        path.canonicalize()
            .map(|path| seen.insert(path))
            .unwrap_or(true)
    });
    if skills.is_empty() {
        return;
    }
    groups.push(SkillMarketGroup {
        platform: platform.to_string(),
        place: place.to_string(),
        root: display_path(root).display().to_string(),
        skills,
        notice: truncated.then(|| format!("Showing the first {LOCAL_CAP} skills.")),
    });
}

fn scan_skills(root: &Path) -> (Vec<SkillMarketSkill>, bool) {
    let mut folders = Vec::new();
    walk_skills(root, 0, &mut folders);
    let truncated = folders.len() >= LOCAL_CAP;
    if truncated {
        folders.truncate(LOCAL_CAP);
    }
    let mut skills: Vec<_> = folders.iter().map(|folder| summarize(folder)).collect();
    skills.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
    (skills, truncated)
}

fn walk_skills(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    let mut children = Vec::new();
    for item in read.flatten() {
        let path = item.path();
        if !path.is_dir() {
            continue;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || skip_dir(&name) {
            continue;
        }
        children.push(path);
    }
    children.sort();
    for path in children {
        if out.len() >= LOCAL_CAP {
            return;
        }
        if path.join(SKILL_FILE).is_file() {
            out.push(path);
            continue;
        }
        if depth < 2 {
            walk_skills(&path, depth + 1, out);
        }
    }
}

fn summarize(folder: &Path) -> SkillMarketSkill {
    let leaf = folder
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "skill".into());
    let install = folder_name(&leaf, "skill").unwrap_or_else(|_| "skill".into());
    let mut name = install.clone();
    let mut description = String::new();
    let mut notice = None;
    match skills::read_skill_file(folder) {
        Ok(Some(text)) => match skills::parse_skill_file(&text) {
            Ok(parsed) => {
                if !parsed.name.is_empty() {
                    name = parsed.name;
                }
                description = parsed.description;
            }
            Err(error) => notice = Some(error),
        },
        Ok(None) => notice = Some(format!("This folder has no {SKILL_FILE}.")),
        Err(error) => notice = Some(error),
    }
    let shown = display_path(folder).display().to_string();
    SkillMarketSkill {
        id: shown.clone(),
        folder: install,
        name,
        description,
        origin: shown,
        files: 0,
        notice,
        blocked: false,
    }
}

fn is_managed_root(path: &Path, settings: &Path, project: Option<&Path>) -> bool {
    let shared = skills::shared_root(settings);
    if same_place(path, &shared)
        || same_place(path, &shared.join("every-project"))
        || same_place(path, &shared.join("library"))
    {
        return true;
    }
    project.is_some_and(|project| same_place(path, &skills::project_root(project)))
}

fn same_place(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => crate::files::is_same_path(left, right),
    }
}

fn overlaps(origin: &Path, dest: &Path) -> bool {
    let Ok(origin) = origin.canonicalize() else {
        return false;
    };
    let Ok(dest) = dest.canonicalize() else {
        return false;
    };
    origin.starts_with(&dest) || dest.starts_with(&origin)
}

fn classify(input: &str) -> Result<SourceKind, String> {
    let text = input.trim().trim_matches('"').trim();
    if text.is_empty() {
        return Err("Enter a link, a repository, or a folder path.".into());
    }
    if text.len() > 2000 {
        return Err("That link is too long.".into());
    }
    let lower = text.to_ascii_lowercase();
    if lower.starts_with("http://") {
        return Err("Use an https link.".into());
    }
    if lower.starts_with("https://") {
        return parse_https(text);
    }
    for (prefix, host) in [
        ("www.github.com/", "https://github.com/"),
        ("github.com/", "https://github.com/"),
        ("www.skills.sh/", "https://skills.sh/"),
        ("skills.sh/", "https://skills.sh/"),
    ] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let rest = &text[text.len() - rest.len()..];
            return parse_https(&format!("{host}{rest}"));
        }
    }
    if looks_local(text) {
        return Ok(SourceKind::Local(PathBuf::from(text)));
    }
    Ok(SourceKind::Remote(parse_shorthand(text)?))
}

fn parse_https(text: &str) -> Result<SourceKind, String> {
    let url = Url::parse(text).map_err(|_| "That link is not a URL.".to_string())?;
    if url.scheme() != "https" {
        return Err("Use an https link.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("That link contains a password. Remove it and try again.".into());
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let parts: Vec<String> = url
        .path_segments()
        .map(|parts| {
            parts
                .filter(|part| !part.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    match host.as_str() {
        "github.com" | "www.github.com" => parse_github(&parts),
        "raw.githubusercontent.com" => parse_raw(&parts),
        "skills.sh" | "www.skills.sh" => parse_skills(&parts),
        _ => Err("Paste a github.com or skills.sh link.".into()),
    }
}

fn parse_github(parts: &[String]) -> Result<SourceKind, String> {
    if parts.len() < 2 {
        return Err("Paste a link to a repository or a skill folder.".into());
    }
    let owner = github_name(&parts[0])?;
    let repo = github_name(strip_git(&parts[1]))?;
    if parts.len() == 2 {
        return Ok(SourceKind::Remote(RemoteLoc {
            owner,
            repo,
            rev: None,
            tail: String::new(),
            skill: None,
            blob: false,
        }));
    }
    match parts[2].as_str() {
        "tree" | "blob" => {
            if parts.len() < 4 {
                return Err("That GitHub link has no branch or folder.".into());
            }
            Ok(SourceKind::Remote(RemoteLoc {
                owner,
                repo,
                rev: None,
                tail: parts[3..].join("/"),
                skill: None,
                blob: parts[2] == "blob",
            }))
        }
        _ => Err("Paste a link to the repository, a folder, or a SKILL.md file.".into()),
    }
}

fn parse_raw(parts: &[String]) -> Result<SourceKind, String> {
    if parts.len() < 4 {
        return Err(format!("Paste a raw link to a {SKILL_FILE} file."));
    }
    let owner = github_name(&parts[0])?;
    let repo = github_name(strip_git(&parts[1]))?;
    let tail = parts[2..].join("/");
    if !tail.ends_with(SKILL_FILE) {
        return Err(format!("Paste a raw link to a {SKILL_FILE} file."));
    }
    Ok(SourceKind::Remote(RemoteLoc {
        owner,
        repo,
        rev: None,
        tail,
        skill: None,
        blob: true,
    }))
}

fn parse_skills(parts: &[String]) -> Result<SourceKind, String> {
    if parts.len() != 2 && parts.len() != 3 {
        return Err("Paste a skills.sh link to a repository or one skill.".into());
    }
    let owner = github_name(&parts[0])?;
    let repo = github_name(&parts[1])?;
    let skill = if parts.len() == 3 {
        Some(skill_name(&parts[2])?)
    } else {
        None
    };
    Ok(SourceKind::Remote(RemoteLoc {
        owner,
        repo,
        rev: None,
        tail: String::new(),
        skill,
        blob: false,
    }))
}

fn parse_shorthand(text: &str) -> Result<RemoteLoc, String> {
    if text.contains(' ') || text.contains('\\') {
        return Err("Paste a github.com link, a skills.sh link, or owner/repo.".into());
    }
    let slashes = text.matches('/').count();
    if slashes != 1 && slashes != 2 {
        return Err("Paste a github.com link, a skills.sh link, or owner/repo.".into());
    }
    let (head, skill) = if slashes == 2 {
        let (head, skill) = text.rsplit_once('/').unwrap();
        (head, Some(skill))
    } else {
        (text, None)
    };
    let (owner_repo, rev) = match head.split_once('@') {
        Some((left, rev)) => (left, Some(rev)),
        None => (head, None),
    };
    let Some((owner, repo)) = owner_repo.split_once('/') else {
        return Err("Paste a github.com link, a skills.sh link, or owner/repo.".into());
    };
    if let Some(rev) = rev {
        check_rev(rev)?;
    }
    Ok(RemoteLoc {
        owner: github_name(owner)?,
        repo: github_name(strip_git(repo))?,
        rev: rev.map(str::to_string),
        tail: String::new(),
        skill: skill.map(skill_name).transpose()?,
        blob: false,
    })
}

fn looks_local(text: &str) -> bool {
    let bytes = text.as_bytes();
    if text.starts_with("\\\\")
        || text.starts_with("./")
        || text.starts_with(".\\")
        || text.starts_with('/')
        || text.contains('\\')
    {
        return true;
    }
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn github_source(source: &str) -> bool {
    let Some((owner, repo)) = source.split_once('/') else {
        return false;
    };
    !repo.contains('/') && github_name(owner).is_ok() && github_name(repo).is_ok()
}

fn github_name(value: &str) -> Result<String, String> {
    let mut chars = value.chars();
    let ok = matches!(chars.next(), Some(ch) if ch.is_ascii_alphanumeric())
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
        && !value.ends_with('.')
        && value != "."
        && value != ".."
        && value.len() <= 100;
    if ok {
        Ok(value.to_string())
    } else {
        Err("That GitHub name is not valid.".into())
    }
}

fn skill_name(value: &str) -> Result<String, String> {
    if skills::check_folder(value).is_ok() {
        Ok(value.to_string())
    } else {
        Err(format!("\"{value}\" is not a skill name."))
    }
}

fn check_rev(rev: &str) -> Result<(), String> {
    if rev.is_empty()
        || rev.len() > 200
        || rev.contains("..")
        || rev.starts_with('/')
        || rev.ends_with('/')
        || !rev
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '/' | '+'))
    {
        return Err("That tag or branch is not valid.".into());
    }
    Ok(())
}

fn strip_git(name: &str) -> &str {
    name.strip_suffix(".git").unwrap_or(name)
}

fn folder_name(dir: &str, repo: &str) -> Result<String, String> {
    let leaf = if dir.is_empty() { repo } else { dir_leaf(dir) };
    if skills::check_folder(leaf).is_ok() {
        return Ok(leaf.to_string());
    }
    let mut cleaned = String::new();
    for ch in leaf.chars() {
        if ch.is_ascii_alphanumeric() {
            cleaned.push(ch.to_ascii_lowercase());
        } else if !cleaned.ends_with('-') {
            cleaned.push('-');
        }
    }
    let cleaned = cleaned.trim_matches('-');
    let cleaned: String = cleaned.chars().take(60).collect();
    let cleaned = cleaned.trim_matches('-');
    let cleaned = if cleaned.is_empty() { "skill" } else { cleaned };
    skills::check_folder(cleaned).map(|value| value.to_string())
}

fn dir_leaf(dir: &str) -> &str {
    dir.rsplit('/')
        .next()
        .filter(|part| !part.is_empty())
        .unwrap_or(dir)
}

fn parent_dir(path: &str) -> String {
    match path.rfind('/') {
        Some(index) => path[..index].to_string(),
        None => String::new(),
    }
}

fn remote_label(locator: &RemoteLoc, prefix: &str) -> String {
    if prefix.is_empty() {
        format!("{}/{}", locator.owner, locator.repo)
    } else {
        format!("{}/{}/{}", locator.owner, locator.repo, prefix)
    }
}

fn skip_dir(name: &str) -> bool {
    SKIP_DIRS.iter().any(|skip| name.eq_ignore_ascii_case(skip))
}

fn skip_dir_path(path: &str) -> bool {
    path.split(['/', '\\']).any(skip_dir)
}

fn join_rel(root: &Path, parts: &[&str]) -> PathBuf {
    let mut path = root.to_path_buf();
    for part in parts {
        path.push(part);
    }
    path
}

fn home_dir() -> Option<PathBuf> {
    let primary = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(primary)
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for &byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn raw_url(owner: &str, repo: &str, rev: &str, path: &str) -> String {
    let mut url = format!(
        "https://raw.githubusercontent.com/{owner}/{repo}/{}",
        encode(rev)
    );
    for part in path.split('/') {
        if part.is_empty() {
            continue;
        }
        url.push('/');
        url.push_str(&encode(part));
    }
    url
}

fn contents_url(owner: &str, repo: &str, rev: &str, dir: &str) -> String {
    let mut url = format!("https://api.github.com/repos/{owner}/{repo}/contents");
    for part in dir.split('/') {
        if part.is_empty() {
            continue;
        }
        url.push('/');
        url.push_str(&encode(part));
    }
    format!("{url}?ref={}", encode(rev))
}

fn allowed_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    matches!(
        host.as_str(),
        "api.github.com"
            | "github.com"
            | "www.github.com"
            | "skills.sh"
            | "www.skills.sh"
            | "raw.githubusercontent.com"
            | "objects.githubusercontent.com"
    ) || host.ends_with(".githubusercontent.com")
}

fn github_message(status: u16, body: &str, what: &str) -> String {
    if status == 403 || status == 429 {
        let lower = body.to_ascii_lowercase();
        if lower.contains("rate limit") {
            return "GitHub's rate limit was reached. Wait a while and try again.".into();
        }
    }
    if status == 404 {
        return format!("GitHub could not find {what}.");
    }
    if status == 409 {
        return format!("{what} has no files yet.");
    }
    format!("GitHub returned {status} for {what}.")
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("ce-ade")
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.error(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    "Too many redirects.",
                ));
            }
            match attempt.url().host_str() {
                Some(host) if allowed_host(host) => attempt.follow(),
                _ => attempt.error(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    "The download redirected to a host ce-ade does not use.",
                )),
            }
        }))
        .build()
        .map_err(|error| format!("Could not start a download: {error}"))
}

async fn get_bytes(
    client: &reqwest::Client,
    url: &str,
    github_api: bool,
) -> Result<(u16, Vec<u8>), String> {
    let parsed = Url::parse(url).map_err(|_| "That link is not a URL.".to_string())?;
    let host = parsed.host_str().unwrap_or("the server").to_string();
    if parsed.scheme() != "https" || !allowed_host(&host) {
        return Err("Paste a github.com or skills.sh link.".into());
    }
    let mut request = client.get(url).header("User-Agent", "ce-ade");
    if github_api {
        request = request
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("Could not reach {host}: {error}"))?;
    let status = response.status().as_u16();
    if response
        .content_length()
        .is_some_and(|len| len > MAX_RESPONSE as u64)
    {
        return Err("That download is too large.".into());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Could not read the reply from {host}: {error}"))?;
    if bytes.len() > MAX_RESPONSE {
        return Err("That download is too large.".into());
    }
    Ok((status, bytes.to_vec()))
}

fn cached_tree(key: &str) -> Option<LoadedTree> {
    let mut cache = TREE_CACHE.lock().unwrap_or_else(|error| error.into_inner());
    cache.retain(|entry| entry.at.elapsed() < Duration::from_secs(180));
    cache
        .iter()
        .find(|entry| entry.key == key)
        .map(|entry| entry.tree.clone())
}

fn store_tree(key: String, tree: LoadedTree) {
    let mut cache = TREE_CACHE.lock().unwrap_or_else(|error| error.into_inner());
    cache.retain(|entry| entry.key != key);
    cache.push(CacheEntry {
        key,
        at: Instant::now(),
        tree,
    });
    if cache.len() > 4 {
        cache.remove(0);
    }
}

fn cached_branch(key: &str) -> Option<String> {
    let mut cache = BRANCH_CACHE
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    cache.retain(|entry| entry.2.elapsed() < Duration::from_secs(600));
    cache
        .iter()
        .find(|entry| entry.0 == key)
        .map(|entry| entry.1.clone())
}

fn store_branch(key: String, branch: String) {
    let mut cache = BRANCH_CACHE
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    cache.retain(|entry| entry.0 != key);
    cache.push((key, branch, Instant::now()));
    if cache.len() > 8 {
        cache.remove(0);
    }
}

#[cfg(test)]
mod tests {
    use super::{
        SKILL_FILE, SourceKind, TreeItem, classify, rev_candidates, scan_skills, skill_dirs,
    };
    use std::fs;

    fn remote(source: &str) -> super::RemoteLoc {
        match classify(source).unwrap() {
            SourceKind::Remote(locator) => locator,
            SourceKind::Local(path) => panic!("expected a remote source, got {}", path.display()),
        }
    }

    fn blob(path: &str) -> TreeItem {
        TreeItem {
            path: path.into(),
            kind: "blob".into(),
            size: Some(12),
        }
    }

    #[test]
    fn links_resolve_to_a_github_repository() {
        let repo = remote("https://github.com/vercel-labs/agent-skills");
        assert_eq!(repo.owner, "vercel-labs");
        assert_eq!(repo.repo, "agent-skills");
        assert!(repo.tail.is_empty() && repo.skill.is_none());

        let tree = remote(
            "https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines",
        );
        assert_eq!(tree.tail, "main/skills/web-design-guidelines");
        assert!(!tree.blob);

        let file = remote(
            "https://github.com/vercel-labs/agent-skills/blob/main/skills/web-design-guidelines/SKILL.md",
        );
        assert!(file.blob);
        assert!(file.tail.ends_with(SKILL_FILE));

        let raw = remote(
            "https://raw.githubusercontent.com/vercel-labs/agent-skills/main/skills/web-design-guidelines/SKILL.md",
        );
        assert_eq!(raw.tail, "main/skills/web-design-guidelines/SKILL.md");

        let site = remote("https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices");
        assert_eq!(site.skill.as_deref(), Some("vercel-react-best-practices"));
        assert_eq!(site.owner, "vercel-labs");

        let short = remote("vercel-labs/agent-skills/vercel-react-best-practices");
        assert_eq!(short.skill.as_deref(), Some("vercel-react-best-practices"));
        let pinned = remote("vercel-labs/agent-skills@v1.2.3");
        assert_eq!(pinned.rev.as_deref(), Some("v1.2.3"));

        let bare = remote("github.com/anthropics/skills");
        assert_eq!(bare.repo, "skills");

        assert!(classify("http://github.com/owner/repo").is_err());
        assert!(classify("https://example.com/owner/repo").is_err());
        assert!(classify("https://user:token@github.com/owner/repo").is_err());
        assert!(classify("https://github.com/owner/repo/issues/1").is_err());

        match classify(r"C:\Users\ada\.claude\skills\review").unwrap() {
            SourceKind::Local(path) => assert!(path.ends_with("review")),
            SourceKind::Remote(_) => panic!("expected a local path"),
        }
    }

    #[test]
    fn a_branch_in_the_path_stays_with_the_revision() {
        let candidates = rev_candidates("main", None, "main/skills/foo");
        assert_eq!(candidates[0], ("main".into(), "skills/foo".into()));
        let pinned = rev_candidates("main", Some("v1.2.3"), "");
        assert_eq!(pinned, vec![("v1.2.3".into(), String::new())]);
    }

    #[test]
    fn a_catalog_keeps_each_skill_and_drops_examples_inside_one() {
        let entries = vec![
            blob("SKILL.md"),
            blob("skills/alpha/SKILL.md"),
            blob("skills/alpha/references/example/SKILL.md"),
            blob("skills/beta/SKILL.md"),
            blob("skills/beta/scripts/run.py"),
            blob("node_modules/pkg/SKILL.md"),
        ];
        let dirs = skill_dirs(&entries, "");
        assert_eq!(
            dirs,
            vec!["skills/alpha".to_string(), "skills/beta".to_string()]
        );
        assert_eq!(
            skill_dirs(&entries, "skills/beta"),
            vec!["skills/beta".to_string()]
        );
    }

    #[test]
    fn local_folders_with_a_skill_file_are_listed() {
        let root = std::env::temp_dir().join(format!(
            "ce-ade-market-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("alpha")).unwrap();
        fs::write(
            root.join("alpha/SKILL.md"),
            "---\nname: Alpha\ndescription: One\n---\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("group/beta")).unwrap();
        fs::write(
            root.join("group/beta/SKILL.md"),
            "---\nname: Beta\ndescription: Two\n---\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("alpha/references/nested")).unwrap();
        fs::write(
            root.join("alpha/references/nested/SKILL.md"),
            "---\nname: Nested\n---\n",
        )
        .unwrap();
        let (skills, _) = scan_skills(&root);
        let names: Vec<_> = skills.iter().map(|skill| skill.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "Beta"]);
        let _ = fs::remove_dir_all(&root);
    }
}
