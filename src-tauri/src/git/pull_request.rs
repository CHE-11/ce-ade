use std::collections::HashMap;
use std::path::{Path, PathBuf};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::branch::{checkout_branch, clean_branch_name, ref_exists};
use super::command::git;
use super::diff::{ensure_repo, truncate_text};
use super::github::{GithubSession, github_session, valid_full_name};
use super::status::{
    ahead_behind, current_branch, is_gist_url, origin_url, resolve_default_branch,
};
use super::sync::{Outcome, pull_default, push_repo};

const NEEDS_GITHUB: &str = "Pull requests need a GitHub origin remote.";
const LIST_LIMIT: u32 = 100;
const COUNT_CHUNK: usize = 20;
const FILE_PAGES: u32 = 10;
const COMMIT_PAGES: u32 = 3;
const AI_DIFF_LIMIT: usize = 20_000;
const AI_LOG_LIMIT: usize = 6_000;

const PR_FIELDS: &str = "number title url state isDraft createdAt updatedAt headRefName baseRefName \
isCrossRepository additions deletions changedFiles reviewDecision author { login } \
headRepository { nameWithOwner } comments { totalCount } labels(first: 10) { nodes { name color } } \
commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GithubRemote {
    pub owner: String,
    pub name: String,
    pub user: Option<String>,
}

impl GithubRemote {
    fn full_name(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }

    fn api(&self, rest: &str) -> String {
        format!("/repos/{}/{}{rest}", self.owner, self.name)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestLabel {
    pub name: String,
    pub color: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestSummary {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// `open`, `closed`, or `merged`.
    pub state: String,
    pub draft: bool,
    pub author: String,
    pub head: String,
    pub base: String,
    pub head_repo: String,
    pub cross_repo: bool,
    pub created_at: String,
    pub updated_at: String,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    pub comments: u64,
    /// `approved`, `changes_requested`, `review_required`, or null.
    pub review_decision: Option<String>,
    /// `success`, `failure`, `pending`, or null when there are no checks.
    pub checks: Option<String>,
    pub labels: Vec<PullRequestLabel>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestList {
    pub owner: String,
    pub repo: String,
    pub account: String,
    pub pulls: Vec<PullRequestSummary>,
    pub total: u64,
    pub truncated: bool,
    pub notice: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestCommit {
    pub sha: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    pub url: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    pub patch: String,
    /// GitHub did not send a patch, for example for a binary or very large file.
    pub no_patch: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestCheck {
    pub name: String,
    /// `success`, `failure`, `pending`, `neutral`, or `skipped`.
    pub state: String,
    pub description: String,
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestTimelineItem {
    pub id: String,
    /// `comment` or `review`.
    pub kind: String,
    pub author: String,
    pub body: String,
    /// Review state: `approved`, `changes_requested`, `commented`, or `dismissed`.
    pub state: Option<String>,
    pub created_at: String,
    pub url: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestDetail {
    pub pull: PullRequestSummary,
    pub body: String,
    pub mergeable: Option<bool>,
    pub mergeable_state: String,
    pub head_sha: String,
    pub merged_by: Option<String>,
    pub merged_at: Option<String>,
    pub commits: Vec<PullRequestCommit>,
    pub commits_truncated: bool,
    pub files: Vec<PullRequestFile>,
    pub files_truncated: bool,
    pub checks: Vec<PullRequestCheck>,
    pub timeline: Vec<PullRequestTimelineItem>,
    pub account: String,
    pub viewer_is_author: bool,
    pub same_repo: bool,
    pub allow_merge: bool,
    pub allow_squash: bool,
    pub allow_rebase: bool,
    /// The head branch is checked out in this repository.
    pub checked_out: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestCounts {
    pub path: String,
    pub open: u64,
    pub current_branch_pr: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePullRequestRequest {
    pub base: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub draft: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedPullRequest {
    pub number: u64,
    pub url: String,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePullRequestRequest {
    pub number: u64,
    pub method: String,
    #[serde(default)]
    pub commit_title: Option<String>,
    #[serde(default)]
    pub commit_message: Option<String>,
    pub head_sha: String,
    #[serde(default)]
    pub delete_branch: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePullRequestRequest {
    pub number: u64,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
}

struct RepoContext {
    path: PathBuf,
    remote: GithubRemote,
    session: GithubSession,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())
}

fn repo_remote(path: &Path) -> Result<GithubRemote, String> {
    ensure_repo(path)?;
    let url = origin_url(path).ok_or_else(|| NEEDS_GITHUB.to_string())?;
    if is_gist_url(&url) {
        return Err(NEEDS_GITHUB.into());
    }
    parse_github_remote(&url).ok_or_else(|| NEEDS_GITHUB.to_string())
}

async fn repo_context(path: &str) -> Result<RepoContext, String> {
    let path = PathBuf::from(path);
    blocking(move || {
        let remote = repo_remote(&path)?;
        let session = github_session(remote.user.as_deref().unwrap_or(""))?;
        Ok(RepoContext {
            path,
            remote,
            session,
        })
    })
    .await?
}

/// Owner and repository of a GitHub remote URL, plus the user named in it, if any.
pub(crate) fn parse_github_remote(url: &str) -> Option<GithubRemote> {
    let url = url.trim();
    if url.is_empty()
        || url
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
    {
        return None;
    }
    let (authority, path) = match url.find("://") {
        Some(index) => {
            let scheme = url[..index].to_ascii_lowercase();
            if !matches!(scheme.as_str(), "https" | "http" | "ssh" | "git") {
                return None;
            }
            url[index + 3..].split_once('/')?
        }
        None => url.split_once(':')?,
    };
    let (user, host) = match authority.rsplit_once('@') {
        Some((user, host)) => (Some(user), host),
        None => (None, authority),
    };
    let host = host.split(':').next().unwrap_or(host);
    if !host.eq_ignore_ascii_case("github.com") && !host.eq_ignore_ascii_case("www.github.com") {
        return None;
    }
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, name) = path.split_once('/')?;
    if name.contains('/') || !valid_full_name(&format!("{owner}/{name}")) {
        return None;
    }
    let user = user
        .map(|user| user.split(':').next().unwrap_or(""))
        .map(percent_decode)
        .filter(|user| !user.is_empty() && !user.eq_ignore_ascii_case("git"));
    Some(GithubRemote {
        owner: owner.to_string(),
        name: name.to_string(),
        user,
    })
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                decoded.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

/// Percent-encodes a branch name for a URL path. Slashes stay, because GitHub expects them.
fn encode_ref(name: &str) -> String {
    let mut encoded = String::new();
    for byte in name.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                encoded.push(byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

fn text(value: &Value, pointer: &str) -> String {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn optional_text(value: &Value, pointer: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|text| !text.is_empty())
}

fn count(value: &Value, pointer: &str) -> u64 {
    value.pointer(pointer).and_then(Value::as_u64).unwrap_or(0)
}

fn is_github_page(url: &str) -> bool {
    url.starts_with("https://github.com/")
        && !url
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
}

fn web_url(value: &Value, pointer: &str) -> Option<String> {
    optional_text(value, pointer)
        .filter(|url| url.starts_with("https://") && !url.chars().any(char::is_whitespace))
}

fn author_name(login: String) -> String {
    if login.is_empty() {
        "ghost".into()
    } else {
        login
    }
}

fn rollup_state(state: &str) -> Option<String> {
    match state.to_ascii_uppercase().as_str() {
        "SUCCESS" => Some("success".into()),
        "FAILURE" | "ERROR" => Some("failure".into()),
        "PENDING" | "EXPECTED" => Some("pending".into()),
        _ => None,
    }
}

/// A pull request node from the GraphQL API.
fn summary_from_graphql(node: &Value) -> Option<PullRequestSummary> {
    let number = node.get("number")?.as_u64()?;
    let url = text(node, "/url");
    if !is_github_page(&url) {
        return None;
    }
    let state = match text(node, "/state").as_str() {
        "OPEN" => "open",
        "MERGED" => "merged",
        _ => "closed",
    };
    let review_decision = match text(node, "/reviewDecision").as_str() {
        "APPROVED" => Some("approved".to_string()),
        "CHANGES_REQUESTED" => Some("changes_requested".to_string()),
        "REVIEW_REQUIRED" => Some("review_required".to_string()),
        _ => None,
    };
    let checks = rollup_state(&text(
        node,
        "/commits/nodes/0/commit/statusCheckRollup/state",
    ));
    let labels = node
        .pointer("/labels/nodes")
        .and_then(Value::as_array)
        .map(|labels| {
            labels
                .iter()
                .map(|label| PullRequestLabel {
                    name: text(label, "/name"),
                    color: text(label, "/color"),
                })
                .filter(|label| !label.name.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Some(PullRequestSummary {
        number,
        title: text(node, "/title"),
        url,
        state: state.into(),
        draft: node
            .get("isDraft")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        author: author_name(text(node, "/author/login")),
        head: text(node, "/headRefName"),
        base: text(node, "/baseRefName"),
        head_repo: text(node, "/headRepository/nameWithOwner"),
        cross_repo: node
            .get("isCrossRepository")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        created_at: text(node, "/createdAt"),
        updated_at: text(node, "/updatedAt"),
        additions: count(node, "/additions"),
        deletions: count(node, "/deletions"),
        changed_files: count(node, "/changedFiles"),
        comments: count(node, "/comments/totalCount"),
        review_decision,
        checks,
        labels,
    })
}

/// A pull request object from the REST API.
fn summary_from_rest(pull: &Value, base_repo: &str) -> Option<PullRequestSummary> {
    let number = pull.get("number")?.as_u64()?;
    let url = text(pull, "/html_url");
    if !is_github_page(&url) {
        return None;
    }
    let merged = pull.get("merged").and_then(Value::as_bool).unwrap_or(false)
        || optional_text(pull, "/merged_at").is_some();
    let state = if merged {
        "merged"
    } else if text(pull, "/state") == "open" {
        "open"
    } else {
        "closed"
    };
    let head_repo = text(pull, "/head/repo/full_name");
    let labels = pull
        .get("labels")
        .and_then(Value::as_array)
        .map(|labels| {
            labels
                .iter()
                .map(|label| PullRequestLabel {
                    name: text(label, "/name"),
                    color: text(label, "/color"),
                })
                .filter(|label| !label.name.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Some(PullRequestSummary {
        number,
        title: text(pull, "/title"),
        url,
        state: state.into(),
        draft: pull.get("draft").and_then(Value::as_bool).unwrap_or(false),
        author: author_name(text(pull, "/user/login")),
        head: text(pull, "/head/ref"),
        base: text(pull, "/base/ref"),
        cross_repo: !head_repo.eq_ignore_ascii_case(base_repo),
        head_repo,
        created_at: text(pull, "/created_at"),
        updated_at: text(pull, "/updated_at"),
        additions: count(pull, "/additions"),
        deletions: count(pull, "/deletions"),
        changed_files: count(pull, "/changed_files"),
        comments: count(pull, "/comments") + count(pull, "/review_comments"),
        review_decision: None,
        checks: None,
        labels,
    })
}

fn summaries(nodes: Option<&Value>) -> Vec<PullRequestSummary> {
    nodes
        .and_then(Value::as_array)
        .map(|nodes| nodes.iter().filter_map(summary_from_graphql).collect())
        .unwrap_or_default()
}

#[derive(Deserialize, Serialize)]
pub struct GithubIssue {
    number: u64,
    title: String,
    url: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubIssueList {
    total_count: u64,
    nodes: Vec<GithubIssue>,
}

pub async fn list_github_issues(path: String) -> Result<GithubIssueList, String> {
    let context = repo_context(&path).await?;
    let remote = &context.remote;
    let query = r#"query($owner: String!, $name: String!, $first: Int!) {
        repository(owner: $owner, name: $name) {
            issues(states: [OPEN], first: $first, orderBy: {field: UPDATED_AT, direction: DESC}) {
                totalCount nodes { number title url }
            }
        }
    }"#;
    let mut data = context.session.graphql(
        query,
        json!({ "owner": remote.owner, "name": remote.name, "first": LIST_LIMIT }),
        "Could not list issues",
        false,
    ).await?;
    let issues = data.pointer_mut("/repository/issues")
        .ok_or("GitHub could not find the repository or you lack access to its issues.")?;
    serde_json::from_value(issues.take()).map_err(|_| "Invalid GitHub issue list.".to_string())
}

pub async fn list_pull_requests(
    path: String,
    state: String,
    filter: String,
) -> Result<PullRequestList, String> {
    let context = match repo_context(&path).await {
        Ok(context) => context,
        Err(notice) => {
            return Ok(PullRequestList {
                owner: String::new(),
                repo: String::new(),
                account: String::new(),
                pulls: Vec::new(),
                total: 0,
                truncated: false,
                notice: Some(notice),
            });
        }
    };
    let remote = &context.remote;
    let action = "Could not list pull requests";
    let (pulls, total) = match filter.as_str() {
        "mine" | "review_requested" => {
            let state_term = match state.as_str() {
                "closed" => "is:closed",
                "all" => "",
                _ => "is:open",
            };
            let filter_term = if filter == "mine" {
                "author:@me"
            } else {
                "review-requested:@me"
            };
            let query = format!(
                "repo:{} is:pr {state_term} {filter_term} sort:updated-desc",
                remote.full_name()
            );
            let graph = format!(
                "query($q: String!, $first: Int!) {{ search(query: $q, type: ISSUE, first: $first) {{ issueCount nodes {{ ... on PullRequest {{ {PR_FIELDS} }} }} }} }}"
            );
            let data = context
                .session
                .graphql(
                    &graph,
                    json!({ "q": query, "first": LIST_LIMIT }),
                    action,
                    false,
                )
                .await?;
            (
                summaries(data.pointer("/search/nodes")),
                count(&data, "/search/issueCount"),
            )
        }
        _ => {
            let states = match state.as_str() {
                "closed" => json!(["CLOSED", "MERGED"]),
                "all" => Value::Null,
                _ => json!(["OPEN"]),
            };
            let graph = format!(
                "query($owner: String!, $name: String!, $states: [PullRequestState!], $first: Int!) {{ repository(owner: $owner, name: $name) {{ pullRequests(states: $states, first: $first, orderBy: {{field: UPDATED_AT, direction: DESC}}) {{ totalCount nodes {{ {PR_FIELDS} }} }} }} }}"
            );
            let data = context
                .session
                .graphql(
                    &graph,
                    json!({ "owner": remote.owner, "name": remote.name, "states": states, "first": LIST_LIMIT }),
                    action,
                    false,
                )
                .await?;
            if data.get("repository").is_none_or(Value::is_null) {
                return Err(format!(
                    "{action}: GitHub could not find {}, or the signed-in account cannot see it.",
                    remote.full_name()
                ));
            }
            (
                summaries(data.pointer("/repository/pullRequests/nodes")),
                count(&data, "/repository/pullRequests/totalCount"),
            )
        }
    };
    Ok(PullRequestList {
        owner: remote.owner.clone(),
        repo: remote.name.clone(),
        account: context.session.account.clone(),
        truncated: total > pulls.len() as u64,
        total,
        pulls,
        notice: None,
    })
}

fn check_from_run(run: &Value) -> Option<PullRequestCheck> {
    let name = text(run, "/name");
    if name.is_empty() {
        return None;
    }
    let state = if text(run, "/status") != "completed" {
        "pending"
    } else {
        match text(run, "/conclusion").as_str() {
            "success" => "success",
            "neutral" | "stale" => "neutral",
            "skipped" => "skipped",
            _ => "failure",
        }
    };
    let description = optional_text(run, "/output/title").unwrap_or_else(|| text(run, "/app/name"));
    Some(PullRequestCheck {
        name,
        state: state.into(),
        description,
        url: web_url(run, "/html_url").or_else(|| web_url(run, "/details_url")),
    })
}

fn check_from_status(status: &Value) -> Option<PullRequestCheck> {
    let name = text(status, "/context");
    if name.is_empty() {
        return None;
    }
    let state = match text(status, "/state").as_str() {
        "success" => "success",
        "pending" => "pending",
        _ => "failure",
    };
    Some(PullRequestCheck {
        name,
        state: state.into(),
        description: text(status, "/description"),
        url: web_url(status, "/target_url"),
    })
}

fn checks_rollup(checks: &[PullRequestCheck]) -> Option<String> {
    if checks.iter().any(|check| check.state == "failure") {
        Some("failure".into())
    } else if checks.iter().any(|check| check.state == "pending") {
        Some("pending".into())
    } else if checks.is_empty() {
        None
    } else {
        Some("success".into())
    }
}

/// The latest approving or blocking review of each reviewer decides the PR.
fn review_decision(reviews: &[Value]) -> Option<String> {
    let mut latest: HashMap<String, String> = HashMap::new();
    for review in reviews {
        let state = text(review, "/state");
        if matches!(
            state.as_str(),
            "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED"
        ) {
            latest.insert(text(review, "/user/login").to_ascii_lowercase(), state);
        }
    }
    if latest.values().any(|state| state == "CHANGES_REQUESTED") {
        Some("changes_requested".into())
    } else if latest.values().any(|state| state == "APPROVED") {
        Some("approved".into())
    } else {
        None
    }
}

fn timeline(reviews: &[Value], comments: &[Value]) -> Vec<PullRequestTimelineItem> {
    let mut items: Vec<PullRequestTimelineItem> = Vec::new();
    for review in reviews {
        let state = match text(review, "/state").as_str() {
            "APPROVED" => "approved",
            "CHANGES_REQUESTED" => "changes_requested",
            "COMMENTED" => "commented",
            "DISMISSED" => "dismissed",
            _ => continue,
        };
        items.push(PullRequestTimelineItem {
            id: format!("review-{}", count(review, "/id")),
            kind: "review".into(),
            author: author_name(text(review, "/user/login")),
            body: text(review, "/body"),
            state: Some(state.into()),
            created_at: text(review, "/submitted_at"),
            url: web_url(review, "/html_url").unwrap_or_default(),
        });
    }
    for comment in comments {
        items.push(PullRequestTimelineItem {
            id: format!("comment-{}", count(comment, "/id")),
            kind: "comment".into(),
            author: author_name(text(comment, "/user/login")),
            body: text(comment, "/body"),
            state: None,
            created_at: text(comment, "/created_at"),
            url: web_url(comment, "/html_url").unwrap_or_default(),
        });
    }
    items.sort_by(|left, right| left.created_at.cmp(&right.created_at));
    items
}

fn file_from_rest(file: &Value) -> Option<PullRequestFile> {
    let path = text(file, "/filename");
    if path.is_empty() {
        return None;
    }
    let previous_path = optional_text(file, "/previous_filename");
    let body = text(file, "/patch");
    let from = previous_path.clone().unwrap_or_else(|| path.clone());
    let status = text(file, "/status");
    let patch = if body.is_empty() {
        String::new()
    } else {
        let old = if status == "added" {
            "/dev/null".to_string()
        } else {
            format!("a/{from}")
        };
        let new = if status == "removed" {
            "/dev/null".to_string()
        } else {
            format!("b/{path}")
        };
        format!("diff --git a/{from} b/{path}\n--- {old}\n+++ {new}\n{body}\n")
    };
    Some(PullRequestFile {
        no_patch: body.is_empty(),
        path,
        previous_path,
        status,
        additions: count(file, "/additions"),
        deletions: count(file, "/deletions"),
        patch,
    })
}

fn commit_from_rest(commit: &Value) -> Option<PullRequestCommit> {
    let sha = text(commit, "/sha");
    if sha.len() < 7 || !sha.chars().all(|character| character.is_ascii_hexdigit()) {
        return None;
    }
    let message = text(commit, "/commit/message");
    let author = optional_text(commit, "/author/login")
        .unwrap_or_else(|| text(commit, "/commit/author/name"));
    Some(PullRequestCommit {
        subject: message.lines().next().unwrap_or("").to_string(),
        author: author_name(author),
        date: text(commit, "/commit/author/date"),
        url: web_url(commit, "/html_url").unwrap_or_default(),
        sha,
    })
}

pub async fn pull_request_detail(path: String, number: u64) -> Result<PullRequestDetail, String> {
    let context = repo_context(&path).await?;
    let remote = &context.remote;
    let session = &context.session;
    let action = "Could not load the pull request";
    let pull: Value = session
        .get_json(&remote.api(&format!("/pulls/{number}")), action)
        .await?;
    let head_sha = text(&pull, "/head/sha");
    if !head_sha
        .chars()
        .all(|character| character.is_ascii_hexdigit())
        || head_sha.len() < 7
    {
        return Err(format!(
            "{action}: GitHub returned an unexpected head commit."
        ));
    }
    let mut summary = summary_from_rest(&pull, &remote.full_name())
        .ok_or_else(|| format!("{action}: GitHub returned an unexpected reply."))?;

    let commits_path = remote.api(&format!("/pulls/{number}/commits?x=1"));
    let files_path = remote.api(&format!("/pulls/{number}/files?x=1"));
    let reviews_path = remote.api(&format!("/pulls/{number}/reviews?x=1"));
    let comments_path = remote.api(&format!("/issues/{number}/comments?x=1"));
    let runs_path = remote.api(&format!("/commits/{head_sha}/check-runs?per_page=100"));
    let status_path = remote.api(&format!("/commits/{head_sha}/status?per_page=100"));
    let (commits, files, reviews, comments, runs, statuses) = futures::join!(
        session.get_pages(&commits_path, COMMIT_PAGES, action),
        session.get_pages(&files_path, FILE_PAGES, action),
        session.get_pages(&reviews_path, 3, action),
        session.get_pages(&comments_path, 5, action),
        session.get_json::<Value>(&runs_path, action),
        session.get_json::<Value>(&status_path, action),
    );
    let (commits, commits_truncated) = commits?;
    let (files, files_truncated) = files?;
    let (reviews, _) = reviews?;
    let (comments, _) = comments?;

    // Checks are extra information. A token without access to them still shows the PR.
    let mut checks: Vec<PullRequestCheck> = runs
        .ok()
        .and_then(|value| value.get("check_runs").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(check_from_run)
        .collect();
    checks.extend(
        statuses
            .ok()
            .and_then(|value| value.get("statuses").and_then(Value::as_array).cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(check_from_status),
    );
    checks.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
    checks.dedup_by(|left, right| left.name == right.name && left.state == right.state);

    summary.review_decision = review_decision(&reviews);
    summary.checks = checks_rollup(&checks);
    let account = session.account.clone();
    let viewer_is_author = summary.author.eq_ignore_ascii_case(&account);
    let same_repo = !summary.cross_repo;
    let head = summary.head.clone();
    let repo_path = context.path.clone();
    let checked_out = same_repo
        && blocking(move || {
            current_branch(&repo_path)
                .map(|current| !current.detached && current.name == head)
                .unwrap_or(false)
        })
        .await
        .unwrap_or(false);

    Ok(PullRequestDetail {
        body: text(&pull, "/body"),
        mergeable: pull.get("mergeable").and_then(Value::as_bool),
        mergeable_state: text(&pull, "/mergeable_state"),
        head_sha,
        merged_by: optional_text(&pull, "/merged_by/login"),
        merged_at: optional_text(&pull, "/merged_at"),
        commits: commits.iter().filter_map(commit_from_rest).collect(),
        commits_truncated,
        files: files.iter().filter_map(file_from_rest).collect(),
        files_truncated,
        timeline: timeline(&reviews, &comments),
        checks,
        account,
        viewer_is_author,
        same_repo,
        allow_merge: pull
            .pointer("/base/repo/allow_merge_commit")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        allow_squash: pull
            .pointer("/base/repo/allow_squash_merge")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        allow_rebase: pull
            .pointer("/base/repo/allow_rebase_merge")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        checked_out,
        pull: summary,
    })
}

struct PushTarget {
    branch: String,
    head: String,
}

/// Pushes the current branch when GitHub does not have its latest commits yet.
fn push_for_pull_request(path: &Path, base: &str) -> Result<(PushTarget, Option<String>), String> {
    let current = current_branch(path)?;
    if current.detached {
        return Err("Check out a branch before opening a pull request.".into());
    }
    if !current.has_commits {
        return Err("Commit something before opening a pull request.".into());
    }
    if current.name == base {
        return Err(format!(
            "{base} is the base branch. Switch to the branch with your changes."
        ));
    }
    let upstream = git(
        path,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
    )
    .ok()
    .map(|value| value.trim().to_string())
    .filter(|value| !value.is_empty());
    let (ahead, _) = ahead_behind(path);
    let mut note = None;
    if upstream.is_none() || ahead > 0 {
        match push_repo(path) {
            Outcome::Ok(message) => note = Some(message),
            Outcome::Skipped(_) => {}
            Outcome::Failed(error) | Outcome::Conflict(error) => {
                return Err(format!("Could not push {}: {error}", current.name));
            }
        }
    }
    let upstream = git(
        path,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
    )
    .ok()
    .map(|value| value.trim().to_string());
    let head = upstream
        .as_deref()
        .and_then(|upstream| upstream.strip_prefix("origin/"))
        .filter(|name| !name.is_empty())
        .unwrap_or(&current.name)
        .to_string();
    Ok((
        PushTarget {
            branch: current.name,
            head,
        },
        note,
    ))
}

pub async fn create_pull_request(
    path: String,
    request: CreatePullRequestRequest,
) -> Result<CreatedPullRequest, String> {
    let title = request.title.trim().to_string();
    if title.is_empty() {
        return Err("Enter a title for the pull request.".into());
    }
    let base = clean_branch_name(&request.base)?;
    let context = repo_context(&path).await?;
    let repo_path = context.path.clone();
    let push_base = base.clone();
    let (target, note) = blocking(move || push_for_pull_request(&repo_path, &push_base)).await??;
    if target.head == base {
        return Err(format!(
            "{} tracks {base}. Push it to its own branch first.",
            target.branch
        ));
    }
    let body = json!({
        "title": title,
        "head": target.head,
        "base": base,
        "body": request.body.trim(),
        "draft": request.draft,
    });
    let reply = context
        .session
        .request(
            Method::POST,
            &context.remote.api("/pulls"),
            Some(&body),
            "Could not open the pull request",
        )
        .await?;
    let created: Value = serde_json::from_str(&reply)
        .map_err(|_| "GitHub returned an unexpected pull request.".to_string())?;
    let number = count(&created, "/number");
    let url = text(&created, "/html_url");
    if number == 0 || !is_github_page(&url) {
        return Err("GitHub returned an unexpected pull request.".into());
    }
    let opened = format!(
        "Opened {}pull request #{number} from {} into {base}",
        if request.draft { "draft " } else { "" },
        target.head
    );
    Ok(CreatedPullRequest {
        number,
        url,
        message: match note {
            Some(note) => format!("{note}. {opened}"),
            None => opened,
        },
    })
}

fn is_ancestor(path: &Path, commit: &str, of: &str) -> bool {
    git(path, &["merge-base", "--is-ancestor", commit, of]).is_ok()
}

/// After a merge on GitHub: leave the merged branch, bring the base up to date, and tidy up.
fn update_after_merge(
    path: &Path,
    head: &str,
    base: &str,
    head_sha: &str,
    delete_local: bool,
) -> Vec<String> {
    let mut notes = Vec::new();
    let on_head = current_branch(path)
        .map(|current| !current.detached && current.name == head)
        .unwrap_or(false);
    if on_head {
        if let Err(error) = checkout_branch(path, base) {
            let fetched = git(path, &["fetch", "origin", base]).is_ok();
            let retried = fetched && checkout_branch(path, &format!("origin/{base}")).is_ok();
            if !retried {
                notes.push(format!("Stayed on {head}: {error}"));
                return notes;
            }
        }
        notes.push(format!("Switched to {base}"));
    }
    let on_base = current_branch(path)
        .map(|current| !current.detached && current.name == base)
        .unwrap_or(false);
    if on_base {
        let is_default = resolve_default_branch(path)
            .map(|branch| branch == base)
            .unwrap_or(false);
        if is_default {
            match pull_default(path) {
                Outcome::Ok(message) => notes.push(message),
                Outcome::Skipped(_) => {}
                Outcome::Failed(error) | Outcome::Conflict(error) => {
                    notes.push(format!("Pull {base} yourself: {error}"))
                }
            }
        } else if git(path, &["fetch", "origin", base]).is_ok() {
            let remote = format!("origin/{base}");
            if git(path, &["merge", "--ff-only", &remote]).is_ok() {
                notes.push(format!("Updated {base}"));
            }
        }
    }
    if delete_local && ref_exists(path, &format!("refs/heads/{head}")) {
        let still_on_head = current_branch(path)
            .map(|current| !current.detached && current.name == head)
            .unwrap_or(true);
        let known = git(path, &["cat-file", "-e", &format!("{head_sha}^{{commit}}")]).is_ok();
        if !still_on_head && known && is_ancestor(path, &format!("refs/heads/{head}"), head_sha) {
            if git(path, &["branch", "-D", "--", head]).is_ok() {
                notes.push(format!("Deleted local branch {head}"));
            }
        } else if !still_on_head {
            notes.push(format!(
                "Kept local branch {head} because it has commits GitHub does not"
            ));
        }
    }
    let _ = git(path, &["fetch", "--quiet", "--prune", "origin"]);
    notes
}

pub async fn merge_pull_request(
    path: String,
    request: MergePullRequestRequest,
) -> Result<String, String> {
    let method = match request.method.as_str() {
        "merge" | "squash" | "rebase" => request.method.clone(),
        _ => return Err("Choose merge, squash, or rebase.".into()),
    };
    let head_sha = request.head_sha.trim().to_string();
    if head_sha.len() < 7
        || !head_sha
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return Err("Reload the pull request before merging.".into());
    }
    let context = repo_context(&path).await?;
    let remote = &context.remote;
    let number = request.number;
    let pull: Value = context
        .session
        .get_json(
            &remote.api(&format!("/pulls/{number}")),
            "Could not load the pull request",
        )
        .await?;
    let head = text(&pull, "/head/ref");
    let base = text(&pull, "/base/ref");
    let same_repo = text(&pull, "/head/repo/full_name").eq_ignore_ascii_case(&remote.full_name());

    let mut body = json!({ "merge_method": method, "sha": head_sha });
    if method != "rebase" {
        if let Some(title) = request
            .commit_title
            .as_deref()
            .map(str::trim)
            .filter(|title| !title.is_empty())
        {
            body["commit_title"] = json!(title);
        }
        if let Some(message) = request
            .commit_message
            .as_deref()
            .map(str::trim)
            .filter(|message| !message.is_empty())
        {
            body["commit_message"] = json!(message);
        }
    }
    context
        .session
        .request(
            Method::PUT,
            &remote.api(&format!("/pulls/{number}/merge")),
            Some(&body),
            "Could not merge the pull request",
        )
        .await?;
    let verb = match method.as_str() {
        "squash" => "Squashed and merged",
        "rebase" => "Rebased and merged",
        _ => "Merged",
    };
    let mut notes = vec![format!("{verb} #{number} into {base}")];

    if request.delete_branch && same_repo && !head.is_empty() {
        let deleted = context
            .session
            .request(
                Method::DELETE,
                &remote.api(&format!("/git/refs/heads/{}", encode_ref(&head))),
                None,
                "Could not delete the branch on GitHub",
            )
            .await;
        match deleted {
            Ok(_) => notes.push(format!("Deleted {head} on GitHub")),
            Err(error)
                if error
                    .to_ascii_lowercase()
                    .contains("reference does not exist") => {}
            Err(error) => notes.push(error),
        }
    }

    if same_repo && !head.is_empty() && !base.is_empty() {
        let repo_path = context.path.clone();
        let delete_local = request.delete_branch;
        let local =
            blocking(move || update_after_merge(&repo_path, &head, &base, &head_sha, delete_local))
                .await;
        match local {
            Ok(local) => notes.extend(local),
            Err(error) => notes.push(error),
        }
    }
    Ok(notes.join(". "))
}

pub async fn review_pull_request(
    path: String,
    number: u64,
    event: String,
    body: String,
) -> Result<String, String> {
    let event = event.trim().to_ascii_uppercase();
    let body = body.trim().to_string();
    let label = match event.as_str() {
        "APPROVE" => "Approved",
        "REQUEST_CHANGES" => "Requested changes on",
        "COMMENT" => "Reviewed",
        _ => return Err("Choose approve, request changes, or comment.".into()),
    };
    if event != "APPROVE" && body.is_empty() {
        return Err("Write a review comment first.".into());
    }
    let context = repo_context(&path).await?;
    let mut payload = json!({ "event": event });
    if !body.is_empty() {
        payload["body"] = json!(body);
    }
    context
        .session
        .request(
            Method::POST,
            &context.remote.api(&format!("/pulls/{number}/reviews")),
            Some(&payload),
            "Could not submit the review",
        )
        .await?;
    Ok(format!("{label} #{number}"))
}

pub async fn comment_pull_request(
    path: String,
    number: u64,
    body: String,
) -> Result<String, String> {
    let body = body.trim().to_string();
    if body.is_empty() {
        return Err("Write a comment first.".into());
    }
    let context = repo_context(&path).await?;
    context
        .session
        .request(
            Method::POST,
            &context.remote.api(&format!("/issues/{number}/comments")),
            Some(&json!({ "body": body })),
            "Could not post the comment",
        )
        .await?;
    Ok(format!("Commented on #{number}"))
}

pub async fn update_pull_request(
    path: String,
    request: UpdatePullRequestRequest,
) -> Result<String, String> {
    let mut payload = serde_json::Map::new();
    let mut changes = Vec::new();
    if let Some(title) = request.title.as_deref().map(str::trim) {
        if title.is_empty() {
            return Err("The title cannot be empty.".into());
        }
        payload.insert("title".into(), json!(title));
        changes.push("Renamed");
    }
    if let Some(body) = request.body.as_deref() {
        payload.insert("body".into(), json!(body.trim()));
        changes.push("Updated the description of");
    }
    if let Some(state) = request.state.as_deref() {
        match state {
            "open" => changes.push("Reopened"),
            "closed" => changes.push("Closed"),
            _ => return Err("A pull request can only be open or closed.".into()),
        }
        payload.insert("state".into(), json!(state));
    }
    if payload.is_empty() {
        return Err("Nothing to change.".into());
    }
    let context = repo_context(&path).await?;
    let number = request.number;
    context
        .session
        .request(
            Method::PATCH,
            &context.remote.api(&format!("/pulls/{number}")),
            Some(&Value::Object(payload)),
            "Could not update the pull request",
        )
        .await?;
    Ok(format!("{} #{number}", changes.join(" and ")))
}

pub async fn set_pull_request_draft(
    path: String,
    number: u64,
    draft: bool,
) -> Result<String, String> {
    let context = repo_context(&path).await?;
    let pull: Value = context
        .session
        .get_json(
            &context.remote.api(&format!("/pulls/{number}")),
            "Could not load the pull request",
        )
        .await?;
    let id = text(&pull, "/node_id");
    if id.is_empty() {
        return Err("GitHub returned an unexpected pull request.".into());
    }
    let (mutation, action, done) = if draft {
        (
            "mutation($id: ID!) { convertPullRequestToDraft(input: {pullRequestId: $id}) { pullRequest { isDraft } } }",
            "Could not convert the pull request to a draft",
            format!("Converted #{number} to a draft"),
        )
    } else {
        (
            "mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }",
            "Could not mark the pull request ready for review",
            format!("Marked #{number} ready for review"),
        )
    };
    context
        .session
        .graphql(mutation, json!({ "id": id }), action, false)
        .await?;
    Ok(done)
}

/// The local branch a pull request from a fork is checked out to.
fn fork_branch_name(number: u64, head: &str) -> String {
    let cleaned: String = head
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.' | '/') {
                character
            } else {
                '-'
            }
        })
        .collect();
    let cleaned = cleaned
        .split('/')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .collect::<Vec<_>>()
        .join("-");
    let cleaned = cleaned.trim_matches(['-', '.']).replace("..", ".");
    let cleaned = cleaned
        .strip_suffix(".lock")
        .unwrap_or(&cleaned)
        .trim_end_matches('.')
        .to_string();
    if cleaned.is_empty() {
        format!("pr-{number}")
    } else {
        format!("pr-{number}-{cleaned}")
    }
}

fn checkout_pull_request_branch(
    path: &Path,
    number: u64,
    head: &str,
    same_repo: bool,
) -> Result<String, String> {
    if same_repo {
        let head = clean_branch_name(head)?;
        let refspec = format!("+refs/heads/{head}:refs/remotes/origin/{head}");
        git(path, &["fetch", "origin", &refspec])?;
        if ref_exists(path, &format!("refs/heads/{head}")) {
            checkout_branch(path, &head)?;
            let remote = format!("origin/{head}");
            if git(path, &["merge", "--ff-only", &remote]).is_err() {
                return Ok(format!(
                    "Checked out {head}. It has local commits, so it was not updated"
                ));
            }
        } else {
            checkout_branch(path, &format!("origin/{head}"))?;
        }
        return Ok(format!("Checked out {head} for #{number}"));
    }
    let local = fork_branch_name(number, head);
    let local = clean_branch_name(&local)?;
    let on_local = current_branch(path)
        .map(|current| !current.detached && current.name == local)
        .unwrap_or(false);
    let pull_ref = format!("refs/pull/{number}/head");
    if on_local {
        git(path, &["fetch", "origin", &pull_ref])?;
        git(path, &["merge", "--ff-only", "FETCH_HEAD"])
            .map_err(|_| format!("{local} has local commits, so it was not updated."))?;
    } else {
        let refspec = format!("{pull_ref}:refs/heads/{local}");
        git(path, &["fetch", "origin", &refspec]).map_err(|error| {
            if error.contains("non-fast-forward") || error.contains("rejected") {
                format!("{local} has local commits, so it was not updated.")
            } else {
                error
            }
        })?;
        checkout_branch(path, &local)?;
    }
    Ok(format!("Checked out #{number} as {local}"))
}

pub async fn checkout_pull_request(path: String, number: u64) -> Result<String, String> {
    let context = repo_context(&path).await?;
    let remote = &context.remote;
    let pull: Value = context
        .session
        .get_json(
            &remote.api(&format!("/pulls/{number}")),
            "Could not load the pull request",
        )
        .await?;
    let head = text(&pull, "/head/ref");
    if head.is_empty() {
        return Err("GitHub did not say which branch this pull request uses.".into());
    }
    let same_repo = text(&pull, "/head/repo/full_name").eq_ignore_ascii_case(&remote.full_name());
    let repo_path = context.path.clone();
    blocking(move || checkout_pull_request_branch(&repo_path, number, &head, same_repo)).await?
}

struct CountTarget {
    path: String,
    remote: GithubRemote,
    branch: String,
}

pub async fn pull_request_counts(paths: Vec<String>) -> Vec<PullRequestCounts> {
    let targets = blocking(move || {
        paths
            .into_iter()
            .filter_map(|path| {
                let repo = Path::new(&path);
                let remote = repo_remote(repo).ok()?;
                let branch = current_branch(repo)
                    .ok()
                    .filter(|current| !current.detached)
                    .map(|current| current.name)
                    .unwrap_or_default();
                Some(CountTarget {
                    path,
                    remote,
                    branch,
                })
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();

    let mut groups: HashMap<String, Vec<CountTarget>> = HashMap::new();
    for target in targets {
        let account = target
            .remote
            .user
            .clone()
            .unwrap_or_default()
            .to_ascii_lowercase();
        groups.entry(account).or_default().push(target);
    }

    let mut counts = Vec::new();
    for (account, targets) in groups {
        let session = match blocking(move || github_session(&account)).await {
            Ok(Ok(session)) => session,
            _ => continue,
        };
        for chunk in targets.chunks(COUNT_CHUNK) {
            counts.extend(count_chunk(&session, chunk).await);
        }
    }
    counts
}

async fn count_chunk(session: &GithubSession, chunk: &[CountTarget]) -> Vec<PullRequestCounts> {
    let mut declarations = Vec::new();
    let mut fields = String::new();
    let mut variables = serde_json::Map::new();
    for (index, target) in chunk.iter().enumerate() {
        declarations.push(format!(
            "$o{index}: String!, $n{index}: String!, $b{index}: String!"
        ));
        fields.push_str(&format!(
            "r{index}: repository(owner: $o{index}, name: $n{index}) {{ pullRequests(states: OPEN) {{ totalCount }} current: pullRequests(states: OPEN, headRefName: $b{index}, first: 5) {{ nodes {{ number isCrossRepository }} }} }} "
        ));
        variables.insert(format!("o{index}"), json!(target.remote.owner));
        variables.insert(format!("n{index}"), json!(target.remote.name));
        variables.insert(format!("b{index}"), json!(target.branch));
    }
    let query = format!("query({}) {{ {fields} }}", declarations.join(", "));
    let Ok(data) = session
        .graphql(
            &query,
            Value::Object(variables),
            "Could not count pull requests",
            true,
        )
        .await
    else {
        return Vec::new();
    };
    chunk
        .iter()
        .enumerate()
        .filter_map(|(index, target)| {
            let repo = data.get(format!("r{index}"))?;
            if repo.is_null() {
                return None;
            }
            let current_branch_pr = if target.branch.is_empty() {
                None
            } else {
                repo.pointer("/current/nodes")
                    .and_then(Value::as_array)
                    .and_then(|nodes| {
                        nodes.iter().find(|node| {
                            !node
                                .get("isCrossRepository")
                                .and_then(Value::as_bool)
                                .unwrap_or(false)
                        })
                    })
                    .and_then(|node| node.get("number").and_then(Value::as_u64))
            };
            Some(PullRequestCounts {
                path: target.path.clone(),
                open: count(repo, "/pullRequests/totalCount"),
                current_branch_pr,
            })
        })
        .collect()
}

/// Commit log and diff between `base` and HEAD, for writing a pull request description.
pub fn collect_pull_request_context(path: &Path, base: &str) -> Result<String, String> {
    ensure_repo(path)?;
    let base = clean_branch_name(base)?;
    let base_ref = if ref_exists(path, &format!("refs/remotes/origin/{base}")) {
        format!("origin/{base}")
    } else if ref_exists(path, &format!("refs/heads/{base}")) {
        base.clone()
    } else {
        return Err(format!(
            "Branch {base} was not found. Refresh and try again."
        ));
    };
    let range = format!("{base_ref}..HEAD");
    let log = git(
        path,
        &[
            "log",
            "--no-merges",
            "-n",
            "60",
            "--format=- %s%n%b",
            &range,
        ],
    )?;
    if log.trim().is_empty() {
        return Err(format!(
            "This branch has no commits that are not on {base}."
        ));
    }
    let three_dot = format!("{base_ref}...HEAD");
    let stat = git(path, &["diff", "--stat", &three_dot]).unwrap_or_default();
    let diff = git(path, &["diff", &three_dot]).unwrap_or_default();
    let (log, _) = truncate_text(log.trim(), AI_LOG_LIMIT);
    let (diff, cut) = truncate_text(&diff, AI_DIFF_LIMIT);
    Ok(format!(
        "Base branch: {base}\n\nCommits:\n{log}\n\nChanged files:\n{}\n\nDiff{}:\n{diff}",
        stat.trim(),
        if cut { " (shortened)" } else { "" }
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::github::request_error;
    use super::{
        GithubRemote, check_from_run, check_from_status, checks_rollup, encode_ref, file_from_rest,
        fork_branch_name, parse_github_remote, review_decision, summary_from_graphql,
        summary_from_rest, timeline,
    };

    fn remote(owner: &str, name: &str, user: Option<&str>) -> Option<GithubRemote> {
        Some(GithubRemote {
            owner: owner.into(),
            name: name.into(),
            user: user.map(str::to_string),
        })
    }

    #[test]
    fn parses_github_remote_urls() {
        assert_eq!(
            parse_github_remote("https://github.com/acme/widget.git"),
            remote("acme", "widget", None)
        );
        assert_eq!(
            parse_github_remote("https://github.com/acme/widget"),
            remote("acme", "widget", None)
        );
        assert_eq!(
            parse_github_remote("https://alice@github.com/acme/widget.git"),
            remote("acme", "widget", Some("alice"))
        );
        assert_eq!(
            parse_github_remote("https://alice%40contoso@github.com/acme/widget.git"),
            remote("acme", "widget", Some("alice@contoso"))
        );
        assert_eq!(
            parse_github_remote("git@github.com:acme/widget.git"),
            remote("acme", "widget", None)
        );
        assert_eq!(
            parse_github_remote("ssh://git@github.com/acme/widget.git"),
            remote("acme", "widget", None)
        );
        assert_eq!(
            parse_github_remote("ssh://git@github.com:22/acme/widget"),
            remote("acme", "widget", None)
        );
        assert_eq!(
            parse_github_remote("https://gitlab.com/acme/widget.git"),
            None
        );
        assert_eq!(
            parse_github_remote("https://github.com.evil.example/acme/widget"),
            None
        );
        assert_eq!(
            parse_github_remote("https://github.com/acme/widget/extra"),
            None
        );
        assert_eq!(parse_github_remote("https://github.com/acme"), None);
        assert_eq!(parse_github_remote("C:\\repos\\widget"), None);
        assert_eq!(parse_github_remote("file:///github.com/acme/widget"), None);
    }

    #[test]
    fn reads_graphql_pull_requests_and_drops_bad_ones() {
        let node = json!({
            "number": 7,
            "title": "Add things",
            "url": "https://github.com/acme/widget/pull/7",
            "state": "OPEN",
            "isDraft": true,
            "headRefName": "feature",
            "baseRefName": "main",
            "isCrossRepository": false,
            "reviewDecision": "APPROVED",
            "author": { "login": "octocat" },
            "comments": { "totalCount": 3 },
            "labels": { "nodes": [{ "name": "bug", "color": "d73a4a" }] },
            "commits": { "nodes": [{ "commit": { "statusCheckRollup": { "state": "FAILURE" } } }] }
        });
        let summary = summary_from_graphql(&node).unwrap();
        assert_eq!(summary.number, 7);
        assert_eq!(summary.state, "open");
        assert!(summary.draft);
        assert_eq!(summary.review_decision.as_deref(), Some("approved"));
        assert_eq!(summary.checks.as_deref(), Some("failure"));
        assert_eq!(summary.comments, 3);
        assert_eq!(summary.labels.len(), 1);

        assert!(
            summary_from_graphql(&json!({ "number": 1, "url": "https://evil.example/pull/1" }))
                .is_none()
        );
        assert!(summary_from_graphql(&json!({ "title": "no number" })).is_none());
        let ghost = summary_from_graphql(&json!({ "number": 2, "url": "https://github.com/a/b/pull/2", "state": "MERGED", "author": null })).unwrap();
        assert_eq!(ghost.state, "merged");
        assert_eq!(ghost.author, "ghost");
    }

    #[test]
    fn reads_rest_pull_requests() {
        let pull = json!({
            "number": 9,
            "title": "Fork change",
            "html_url": "https://github.com/acme/widget/pull/9",
            "state": "closed",
            "merged_at": "2026-01-02T00:00:00Z",
            "user": { "login": "bob" },
            "head": { "ref": "patch-1", "repo": { "full_name": "bob/widget" } },
            "base": { "ref": "main" },
            "comments": 2,
            "review_comments": 1
        });
        let summary = summary_from_rest(&pull, "acme/widget").unwrap();
        assert_eq!(summary.state, "merged");
        assert!(summary.cross_repo);
        assert_eq!(summary.comments, 3);
    }

    #[test]
    fn timeline_is_sorted_and_skips_pending_reviews() {
        let reviews = vec![
            json!({ "id": 1, "state": "APPROVED", "user": { "login": "amy" }, "submitted_at": "2026-01-03T00:00:00Z", "body": "" }),
            json!({ "id": 2, "state": "PENDING", "user": { "login": "amy" }, "submitted_at": "2026-01-04T00:00:00Z" }),
        ];
        let comments = vec![
            json!({ "id": 5, "user": { "login": "bo" }, "created_at": "2026-01-01T00:00:00Z", "body": "first" }),
            json!({ "id": 6, "user": { "login": "cy" }, "created_at": "2026-01-05T00:00:00Z", "body": "last" }),
        ];
        let items = timeline(&reviews, &comments);
        let ids: Vec<&str> = items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, vec!["comment-5", "review-1", "comment-6"]);
        assert_eq!(items[1].state.as_deref(), Some("approved"));
    }

    #[test]
    fn latest_review_per_person_decides() {
        let reviews = vec![
            json!({ "state": "CHANGES_REQUESTED", "user": { "login": "amy" } }),
            json!({ "state": "APPROVED", "user": { "login": "Amy" } }),
            json!({ "state": "COMMENTED", "user": { "login": "bo" } }),
        ];
        assert_eq!(review_decision(&reviews).as_deref(), Some("approved"));
        let blocked = vec![
            json!({ "state": "APPROVED", "user": { "login": "amy" } }),
            json!({ "state": "CHANGES_REQUESTED", "user": { "login": "bo" } }),
        ];
        assert_eq!(
            review_decision(&blocked).as_deref(),
            Some("changes_requested")
        );
        assert_eq!(review_decision(&[]), None);
    }

    #[test]
    fn checks_map_to_simple_states() {
        let run = check_from_run(&json!({ "name": "build", "status": "completed", "conclusion": "timed_out", "html_url": "https://github.com/a/b/runs/1" })).unwrap();
        assert_eq!(run.state, "failure");
        let pending = check_from_run(&json!({ "name": "test", "status": "in_progress" })).unwrap();
        assert_eq!(pending.state, "pending");
        let status = check_from_status(
            &json!({ "context": "ci/x", "state": "success", "target_url": "javascript:alert(1)" }),
        )
        .unwrap();
        assert_eq!(status.url, None);
        assert_eq!(checks_rollup(&[status.clone()]).as_deref(), Some("success"));
        assert_eq!(
            checks_rollup(&[status, pending.clone()]).as_deref(),
            Some("pending")
        );
        assert_eq!(checks_rollup(&[pending, run]).as_deref(), Some("failure"));
        assert_eq!(checks_rollup(&[]), None);
    }

    #[test]
    fn file_patches_get_a_diff_header() {
        let file = file_from_rest(&json!({ "filename": "src/new.rs", "status": "added", "additions": 1, "patch": "@@ -0,0 +1 @@\n+hi" })).unwrap();
        assert!(file.patch.starts_with(
            "diff --git a/src/new.rs b/src/new.rs\n--- /dev/null\n+++ b/src/new.rs\n@@"
        ));
        let binary =
            file_from_rest(&json!({ "filename": "logo.png", "status": "modified" })).unwrap();
        assert!(binary.no_patch);
        assert!(binary.patch.is_empty());
    }

    #[test]
    fn fork_branches_get_safe_names() {
        assert_eq!(fork_branch_name(12, "feature/login"), "pr-12-feature-login");
        assert_eq!(fork_branch_name(3, "../.."), "pr-3");
        assert_eq!(fork_branch_name(5, "topic.lock"), "pr-5-topic");
        assert_eq!(fork_branch_name(4, "fix bug~1"), "pr-4-fix-bug-1");
        assert_eq!(encode_ref("feature/a b#c"), "feature/a%20b%23c");
    }

    #[test]
    fn api_errors_are_readable_and_redacted() {
        assert_eq!(
            request_error("Could not merge", 401, "{}"),
            "GitHub rejected the saved sign-in. Sign in again from Settings."
        );
        assert!(request_error("Could not merge", 404, "{}").contains("cannot see this repository"));
        let message = request_error(
            "Could not open the pull request",
            422,
            r#"{"message":"Validation Failed","errors":[{"message":"A pull request already exists for acme:feature."}]}"#,
        );
        assert!(message.contains("already exists"));
        let secret = request_error(
            "Could not merge",
            405,
            r#"{"message":"bad ghp_abcdefghijklmnopqrstuvwxyz"}"#,
        );
        assert!(!secret.contains("ghp_"));
    }
}
