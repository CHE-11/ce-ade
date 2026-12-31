//! Local half of an encrypted handoff. Only the paired device registry supplies
//! paths and workspace slots. Received objects stay in a private repo until review.
use super::*;
use crate::{agent_ignore, git::command::prepare};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path};
use workflow::{branch, clean, head, identity, origin, task_name, valid_sha};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Context {
    project: PathBuf,
    inbox: PathBuf,
    peer: Uuid,
    slot: Uuid,
    agent: bool,
    limit: u64,
    count: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Package {
    remote: String,
    branch: String,
    base: String,
    head: String,
    index: String,
    work: String,
    size: u64,
    hash: String,
    files: usize,
    commits: usize,
    excluded: usize,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Info,
    Status {
        since: Option<String>,
    },
    List {
        path: String,
        offset: usize,
    },
    Preview {
        path: String,
        view: String,
    },
    Export {
        base: String,
        transfer: Uuid,
    },
    Read {
        transfer: Uuid,
        offset: u64,
    },
    Begin {
        transfer: Uuid,
        package: Package,
    },
    Write {
        transfer: Uuid,
        offset: u64,
        data: String,
    },
    Import {
        transfer: Uuid,
    },
    Review {
        transfer: Uuid,
        method: String,
        commit: Option<String>,
        paths: Option<Vec<String>>,
    },
    Inspect {
        transfer: Uuid,
        token: Uuid,
        path: String,
    },
    Resolve {
        transfer: Uuid,
        token: Uuid,
        path: String,
        text: Option<String>,
    },
    Hunks {
        transfer: Uuid,
        token: Uuid,
        path: String,
        selected: Vec<usize>,
    },
    Verify {
        transfer: Uuid,
        token: Uuid,
        check: String,
    },
    Apply {
        transfer: Uuid,
        token: Uuid,
    },
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn path_str(p: &Path) -> Outcome<&str> {
    p.to_str().ok_or("Use UTF-8 paths.".into())
}
fn io<T>(r: std::io::Result<T>) -> Outcome<T> {
    r.map_err(|e| e.to_string())
}
fn save(file: &Path, value: &impl Serialize) -> Outcome<()> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    let mut f = io(File::create_new(file))?;
    io(f.write_all(&bytes))?;
    io(f.sync_all())
}
fn load<T: serde::de::DeserializeOwned>(file: &Path) -> Outcome<T> {
    let mut f = regular(file)?;
    let mut data = Vec::new();
    io(f.read_to_end(&mut data))?;
    serde_json::from_slice(&data)
        .map_err(|_| "Incomplete workspace record. Review the retained work.".into())
}
fn regular(p: &Path) -> Outcome<File> {
    if !files::plain(p)?.is_file() {
        return Err("Expected a regular file.".into());
    }
    io(File::open(p))
}

fn run(repo: &Path, index: Option<&Path>, args: &[&str]) -> Outcome<Vec<u8>> {
    let mut cmd = prepare(
        repo,
        &[
            "--no-replace-objects",
            "--literal-pathspecs",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.longpaths=true",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.symlinks=false",
            "-c",
            "commit.gpgSign=false",
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.file.allow=always",
            "-c",
            "fetch.fsckObjects=true",
            "-c",
            "diff.autoRefreshIndex=false",
        ],
        false,
    );
    cmd.env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("GIT_NO_LAZY_FETCH", "1");
    if let Some(index) = index {
        cmd.env("GIT_INDEX_FILE", index);
    }
    let out = io(cmd.args(args).output())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr)
            .chars()
            .take(600)
            .collect());
    }
    Ok(out.stdout)
}
fn git(repo: &Path, args: &[&str]) -> Outcome<String> {
    Ok(String::from_utf8(run(repo, None, args)?)
        .map_err(|_| "Use UTF-8 filenames.")?
        .trim_end_matches(['\n', '\r'])
        .to_owned())
}
fn permitted(project: &Path, path: &str) -> bool {
    safe_name(path)
        && !path.split('/').any(|p| {
            matches!(
                p.to_ascii_lowercase().as_str(),
                "incoming" | ".gitattributes" | ".gitmodules" | ".lfsconfig"
            )
        })
        && !agent_ignore::is_blocked(project, path, false)
}
fn repo_id(repo: &Path) -> Outcome<String> {
    if !git(repo, &["rev-parse", "--show-prefix"])?.is_empty() {
        return Err("Select a repository root.".into());
    }
    if let Ok(url) = origin(repo) {
        return identity(&url);
    }
    let first = git(
        repo,
        &["rev-list", "--max-parents=0", "--first-parent", "HEAD"],
    )?;
    if !valid_sha(&first) {
        return Err("Commit a shared base first.".into());
    }
    Ok(hash(format!("local/{first}").as_bytes()))
}
fn local_info(project: &Path) -> Outcome<Value> {
    let name = branch(project)?;
    let history = git(project, &["rev-list", "--max-count=256", "HEAD"])?;
    let mut v = json!({"remote":repo_id(project)?,"branch":name,"head":head(project)?,
        "history":history.lines().collect::<Vec<_>>(),"format":git(project,&["rev-parse","--show-object-format"])?});
    if let Ok(upstream) = git(project, &["rev-parse", "--verify", "@{u}"]) {
        v["origin"] = json!(upstream);
        let counts = git(
            project,
            &["rev-list", "--left-right", "--count", "HEAD...@{u}"],
        )?;
        if let Some((a, b)) = counts.split_once('\t') {
            v["ahead"] = json!(a);
            v["behind"] = json!(b);
        }
    }
    Ok(v)
}

pub(super) fn validate_link(home: &Path, project: &Path) -> Outcome<Value> {
    let v: Value = load(&home.join("linked.json"))?;
    if v["project"] != json!(folder(project)?)
        || v["remote"] != repo_id(project)?
        || folder(&home.join("Workspace"))? != home.join("Workspace")
        || folder(&home.join("Task"))? != home.join("Task")
        || branch(&home.join("Task"))? != task_name(home)?
    {
        return Err("Workspace changed. Check project access and reconnect.".into());
    }
    Ok(v)
}
fn listed(repo: &Path, rev: &str, project: &Path) -> Outcome<Vec<String>> {
    let rows = git(repo, &["ls-tree", "-r", "-z", rev])?;
    let mut out = Vec::new();
    let mut unique = HashSet::new();
    for row in rows.split_terminator('\0') {
        let (info, name) = row.split_once('\t').ok_or("Invalid Git tree.")?;
        if !permitted(project, name) {
            continue;
        }
        if !info.starts_with("100") || !unique.insert(name.to_lowercase()) {
            return Err(
                "Linked files, submodules and case collisions require manual transfer.".into(),
            );
        }
        out.push(name.to_owned());
    }
    Ok(out)
}
pub(super) fn tracked(home: &Path, base: &str) -> Outcome<Vec<Entry>> {
    let v: Value = load(&home.join("linked.json"))?;
    let project = Path::new(v["project"].as_str().ok_or("Invalid workspace.")?);
    Ok(listed(&home.join("Task"), base, project)?
        .into_iter()
        .map(|path| Entry {
            path,
            size: 0,
            hash: String::new(),
        })
        .collect())
}
pub(super) fn filter_stage(home: &Path, paths: &mut Vec<String>) -> Outcome<()> {
    let v: Value = load(&home.join("linked.json"))?;
    let project = Path::new(v["project"].as_str().ok_or("Invalid workspace.")?);
    paths.retain(|p| permitted(project, p));
    Ok(())
}

// Polls from multiple panels share one observer. A missed filesystem event
// can delay a refresh only until the safety rescan.
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    sync::atomic::AtomicU64,
    time::{Duration, Instant},
};
struct Observer {
    _watch: RecommendedWatcher,
    change: Arc<AtomicU64>,
    seen: u64,
    revision: String,
    checked: Instant,
    used: Instant,
}
static OBSERVERS: LazyLock<Mutex<HashMap<PathBuf, Observer>>> = LazyLock::new(Default::default);
fn observer(local: &Local, since: Option<&str>) -> Option<(Arc<AtomicU64>, u64, bool)> {
    let mut map = OBSERVERS.lock().ok()?;
    if !map.contains_key(&local.work) {
        if map.len() >= 12 {
            return None;
        }
        let change = Arc::new(AtomicU64::new(1));
        let clock = change.clone();
        let mut watch = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if event.is_ok_and(|e| {
                e.kind.is_access()
                    || e.paths.iter().all(|p| {
                        p.components().any(|s| {
                            matches!(
                                s.as_os_str().to_str(),
                                Some("node_modules" | "target" | ".cache" | "dist" | "objects")
                            )
                        })
                    })
            }) {
                return;
            }
            clock.fetch_add(1, Ordering::Release);
        })
        .ok()?;
        watch.watch(&local.work, RecursiveMode::Recursive).ok()?;
        if local.ctx.agent {
            watch
                .watch(&local.repo.join(".git"), RecursiveMode::Recursive)
                .ok()?;
        } else if local.repo.join(".git").is_file() {
            let dir = git(&local.repo, &["rev-parse", "--absolute-git-dir"]).ok()?;
            watch
                .watch(Path::new(&dir), RecursiveMode::Recursive)
                .ok()?;
        }
        if map.is_empty() {
            std::thread::spawn(|| {
                loop {
                    std::thread::sleep(Duration::from_secs(10));
                    let Ok(mut map) = OBSERVERS.lock() else { break };
                    map.retain(|_, v| v.used.elapsed() < Duration::from_secs(20));
                    if map.is_empty() {
                        break;
                    }
                }
            });
        }
        map.insert(
            local.work.clone(),
            Observer {
                _watch: watch,
                change,
                seen: 0,
                revision: String::new(),
                checked: Instant::now(),
                used: Instant::now(),
            },
        );
    }
    let row = map.get_mut(&local.work)?;
    row.used = Instant::now();
    let current = row.change.load(Ordering::Acquire);
    let warm = since == Some(&row.revision)
        && current == row.seen
        && row.checked.elapsed() < Duration::from_secs(12);
    Some((row.change.clone(), current, warm))
}

struct Local {
    ctx: Context,
    home: PathBuf,
    repo: PathBuf,
    work: PathBuf,
}
impl Local {
    fn new(mut ctx: Context) -> Outcome<Self> {
        ctx.project = folder(&ctx.project)?;
        let inbox = folder(&ctx.inbox)?;
        if inbox.starts_with(&ctx.project) || ctx.project.starts_with(&inbox) {
            return Err("Choose an inbox outside the approved project.".into());
        }
        let root = child(&inbox, &ctx.peer.to_string())?;
        let home = child(&root, &format!("session-{}", ctx.slot))?;
        let (repo, work) = if ctx.agent {
            (home.join("Task"), home.join("Workspace"))
        } else {
            (ctx.project.clone(), ctx.project.clone())
        };
        Ok(Self {
            ctx,
            home,
            repo,
            work,
        })
    }
    fn transfer(&self, id: Uuid) -> Outcome<PathBuf> {
        let name = format!("transfer-{id}");
        // Git for Windows cannot start in a long working directory even with
        // core.longpaths. Keep existing sessions resumable at their original paths.
        #[cfg(windows)]
        if !io(self.home.join(&name).try_exists())? {
            let peer = self.home.parent().ok_or("Missing workspace owner.")?;
            let key = hash(format!("{}:{id}", self.ctx.slot).as_bytes());
            return child(peer, &format!("t-{}", &key[..32]));
        }
        child(&self.home, &name)
    }
    fn work_arg(&self) -> String {
        format!("--work-tree={}", self.work.display())
    }
    fn valid(&self, path: &str) -> bool {
        permitted(&self.ctx.project, path) && permitted(&self.work, path)
    }
    fn changes(&self) -> Outcome<(Vec<Value>, usize)> {
        let raw = git(
            &self.repo,
            &[
                &self.work_arg(),
                "status",
                "--porcelain=v1",
                "--untracked-files=all",
                "-z",
            ],
        )?;
        let mut items = raw.split_terminator('\0');
        let mut out = Vec::new();
        let mut excluded = 0;
        while let Some(row) = items.next() {
            let code = row.get(..2).ok_or("Invalid Git status.")?;
            let path = row.get(3..).ok_or("Invalid Git path.")?;
            let old = if code.contains(['R', 'C']) {
                Some(items.next().ok_or("Missing rename source.")?)
            } else {
                None
            };
            if !self.valid(path) || old.is_some_and(|p| !self.valid(p)) {
                excluded += 1;
                continue;
            }
            let mut stamp = String::new();
            let file = self.work.join(path);
            if file.exists() {
                let meta = files::plain(&file)?;
                if !meta.is_file() {
                    return Err("Submodule or nested repository. Link it separately.".into());
                }
                stamp = format!("{}-{:?}", meta.len(), meta.modified().ok());
            }
            out.push(json!({"path":path,"code":code,"old":old,"stamp":stamp}));
            if out.len() > MAX_FILES {
                return Err("Too many changes for a handoff.".into());
            }
        }
        Ok((out, excluded))
    }
    fn status(&self, since: Option<String>) -> Outcome<Value> {
        let watch = observer(self, since.as_deref());
        if watch.as_ref().is_some_and(|(_, _, warm)| *warm) {
            return Ok(json!({"revision":since}));
        }
        if self.ctx.agent {
            validate_link(&self.home, &self.ctx.project)?;
        }
        let (changes, excluded) = self.changes()?;
        let mut info = local_info(&self.repo)?;
        info.as_object_mut().unwrap().remove("history");
        if self.ctx.agent {
            let link = validate_link(&self.home, &self.ctx.project)?;
            let base = link["head"].as_str().ok_or("Missing base.")?;
            info["base"] = json!(base);
            let committed = paths_between(&self.repo, base, "HEAD")?
                .into_iter()
                .filter(|n| self.valid(n))
                .take(MAX_FILES)
                .collect::<Vec<_>>();
            info["committed"] = json!(committed);
            info["ahead"] = json!(git(
                &self.repo,
                &["rev-list", "--count", &format!("{base}..HEAD")]
            )?);
        }
        let index = git(&self.repo, &["ls-files", "-s", "-z"])?;
        let revision = hash(format!("{info}{changes:?}{index}{excluded}").as_bytes());
        if let Some((clock, seen, _)) = watch
            && let Ok(mut map) = OBSERVERS.lock()
            && let Some(row) = map.get_mut(&self.work)
            && Arc::ptr_eq(&row.change, &clock)
        {
            row.seen = seen;
            row.checked = Instant::now();
            row.revision = revision.clone();
        }
        if since.as_ref() == Some(&revision) {
            return Ok(json!({"revision":revision}));
        }
        info["revision"] = json!(revision);
        info["changes"] = json!(changes);
        info["excluded"] = json!(excluded);
        Ok(info)
    }
    fn list(&self, path: &str, offset: usize) -> Outcome<Value> {
        if !path.is_empty() && !self.valid(path) {
            return Err("Folder unavailable.".into());
        }
        let root = self.work.join(path);
        if folder(&root)? != root {
            return Err("Folder changed.".into());
        }
        let mut entries = Vec::new();
        for row in io(fs::read_dir(&root))? {
            let row = io(row)?;
            let Ok(name) = row.file_name().into_string() else {
                continue;
            };
            let name = if path.is_empty() {
                name
            } else {
                format!("{path}/{name}")
            };
            if !self.valid(&name) {
                continue;
            }
            let Ok(m) = files::plain(&row.path()) else {
                continue;
            };
            if m.is_dir()
                && (agent_ignore::is_blocked(&self.ctx.project, &name, true)
                    || row.path().join(".git").exists())
            {
                continue;
            }
            entries.push((!m.is_dir(), name, m.len()));
            if entries.len() > 20000 {
                return Err("Choose a smaller directory.".into());
            }
        }
        entries.sort();
        Ok(
            json!({"more":offset.saturating_add(100)<entries.len(),"entries":entries.into_iter().skip(offset).take(100)
            .map(|(file,path,size)|json!({"path":path,"directory":!file,"size":size})).collect::<Vec<_>>()}),
        )
    }
    fn preview(&self, path: &str, view: &str) -> Outcome<Value> {
        if !self.valid(path) {
            return Err("File excluded.".into());
        }
        let file = self.work.join(path);
        if file.exists()
            && (folder(file.parent().ok_or("No folder.")?)? != file.parent().unwrap()
                || !files::plain(&file)?.is_file())
        {
            return Err("Unsafe file.".into());
        }
        let content = match view {
            "file" => read_text(&file)?,
            "diff" | "staged" | "unstaged" | "all" => {
                let work = self.work_arg();
                let mut args = vec![
                    &work as &str,
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-renames",
                ];
                let link;
                match view {
                    "staged" => args.push("--cached"),
                    "unstaged" => {}
                    "all" if self.ctx.agent => {
                        link = validate_link(&self.home, &self.ctx.project)?;
                        args.push(link["head"].as_str().ok_or("Invalid base.")?);
                    }
                    _ => args.push("HEAD"),
                }
                args.extend(["--", path]);
                let data = run(&self.repo, None, &args)?;
                if data.is_empty()
                    && view != "staged"
                    && file.is_file()
                    && git(&self.repo, &["ls-files", "--error-unmatch", "--", path]).is_err()
                {
                    read_text(&file)?
                } else {
                    text_body(data)
                }
            }
            _ => return Err("Unknown preview.".into()),
        };
        Ok(json!({"text":content}))
    }
}
const TEXT_LIMIT: usize = 96 * 1024;
fn text_body(bytes: Vec<u8>) -> Option<String> {
    if bytes.len() > TEXT_LIMIT || bytes.contains(&0) {
        None
    } else {
        String::from_utf8(bytes).ok()
    }
}
fn read_text(path: &Path) -> Outcome<Option<String>> {
    let mut data = Vec::new();
    io(regular(path)?
        .take(TEXT_LIMIT as u64 + 1)
        .read_to_end(&mut data))?;
    Ok(text_body(data))
}

fn fingerprint(p: &Path) -> Outcome<String> {
    let mut f = regular(p)?;
    let mut h = Sha256::new();
    io(std::io::copy(&mut f, &mut h))?;
    Ok(format!("{:x}", h.finalize()))
}
fn ancestor(repo: &Path, base: &str, tip: &str) -> Outcome<()> {
    git(repo, &["merge-base", "--is-ancestor", base, tip])
        .map(|_| ())
        .map_err(|_| "Missing shared base. Fetch the branch on both computers first.".into())
}
fn ref_for(id: Uuid, kind: &str) -> String {
    format!("refs/ce-ade/handoff/{id}/{kind}")
}
fn snapshot_commit(repo: &Path, tree: &str, parent: &str, title: &str) -> Outcome<String> {
    git(
        repo,
        &[
            "-c",
            "user.name=ce-ade",
            "-c",
            "user.email=workspace@localhost",
            "commit-tree",
            tree,
            "-p",
            parent,
            "-m",
            title,
        ],
    )
}
fn check_history(repo: &Path, project: &Path, p: &Package) -> Outcome<()> {
    for sha in [&p.base, &p.head, &p.index, &p.work] {
        if !valid_sha(sha)
            || sha.len() != p.base.len()
            || git(repo, &["cat-file", "-t", sha])? != "commit"
        {
            return Err("Invalid handoff objects.".into());
        }
    }
    ancestor(repo, &p.base, &p.head)?;
    for rev in [&p.index, &p.work] {
        if git(repo, &["show", "-s", "--format=%P", rev])? != p.head {
            return Err("Snapshot parent changed.".into());
        }
    }
    let range = format!("{}..{}", p.base, p.head);
    let new = git(repo, &["rev-list", "--max-count=257", &range])?;
    if new.lines().count() != p.commits || p.commits > 256 {
        return Err("Split the handoff into 256 commits or fewer.".into());
    }
    let mut changed = HashSet::new();
    for rev in new.lines().chain([p.index.as_str(), p.work.as_str()]) {
        let rows = git(
            repo,
            &[
                "diff-tree",
                "--root",
                "--no-commit-id",
                "--no-renames",
                "-r",
                "-m",
                "--raw",
                "-z",
                rev,
            ],
        )?;
        let mut rows = rows.split_terminator('\0');
        while let Some(meta) = rows.next() {
            let path = rows.next().ok_or("Invalid Git history.")?;
            if !permitted(project, path) {
                return Err("Protected path in staged files or commit history. Review the range before sending.".into());
            }
            if meta
                .trim_start_matches(':')
                .split_whitespace()
                .take(2)
                .any(|m| matches!(m, "160000" | "120000"))
            {
                return Err("Transfer submodules and symbolic links separately.".into());
            }
            changed.insert(path.to_owned());
        }
    }
    if changed.len() > MAX_FILES {
        return Err("Too many changed files.".into());
    }
    let exclude = format!("^{}", p.base);
    let objects = git(
        repo,
        &[
            "rev-list",
            "--objects",
            "--no-object-names",
            &p.work,
            &p.index,
            &exclude,
        ],
    )?;
    if objects.lines().count() > 20000 {
        return Err("Too many objects for a handoff.".into());
    }
    // LFS pointers do not contain the file bytes. Never present them as complete files.
    for rev in [&p.work, &p.index, &p.head] {
        if !changed.is_empty()
            && git(
                repo,
                &[
                    "grep",
                    "-Il",
                    "-E",
                    "^version https://git-lfs[.]github[.]com/spec/v1$",
                    rev,
                    "--",
                ],
            )
            .is_ok_and(|s| {
                s.lines().any(|line| {
                    line.split_once(':')
                        .is_some_and(|(_, path)| changed.contains(path))
                })
            })
        {
            return Err("Git LFS objects require a separate fetch.".into());
        }
    }
    Ok(())
}

impl Local {
    fn capture(&self, dir: &Path) -> Outcome<(String, String, usize, usize)> {
        let (changes, excluded) = self.changes()?;
        if changes.len() > self.ctx.count {
            return Err("File count exceeds the pairing limit.".into());
        }
        let idx = dir.join(format!("index-{}", Uuid::new_v4()));
        let original = self
            .repo
            .join(git(&self.repo, &["rev-parse", "--git-path", "index"])?);
        io(fs::copy(original, &idx))?;
        let tree = || -> Outcome<String> {
            Ok(
                String::from_utf8(run(&self.repo, Some(&idx), &["write-tree"])?)
                    .map_err(|_| "Invalid tree.")?
                    .trim()
                    .to_owned(),
            )
        };
        let staged = tree().map_err(|_| "Resolve index conflicts first.")?;
        let mut bytes = 0u64;
        let mut paths = Vec::new();
        for row in &changes {
            let name = row["path"].as_str().ok_or("Missing path.")?;
            let code = row["code"].as_str().unwrap_or("");
            if code.contains('U') || matches!(code, "DD" | "AA") {
                return Err("Resolve index conflicts first.".into());
            }
            if code.ends_with(' ') {
                continue;
            }
            let path = self.work.join(name);
            if path.exists() {
                let m = files::plain(&path)?;
                if !m.is_file()
                    || folder(path.parent().ok_or("Missing parent.")?)? != path.parent().unwrap()
                {
                    return Err("Unsafe workspace path.".into());
                }
                bytes = bytes.saturating_add(m.len());
            }
            paths.push(name);
            if let Some(old) = row["old"].as_str().filter(|_| code.ends_with('R')) {
                paths.push(old);
            }
        }
        if bytes > MAX_BYTES.min(self.ctx.limit * 1048576) {
            return Err("Working files exceed the pairing limit.".into());
        }
        let work = self.work_arg();
        for chunk in paths.chunks(40) {
            let mut args = vec![work.as_str(), "add", "-A", "--"];
            args.extend_from_slice(chunk);
            run(&self.repo, Some(&idx), &args)?;
        }
        Ok((staged, tree()?, changes.len(), excluded))
    }
    fn package_ok(&self, p: &Package) -> Outcome<()> {
        if p.size == 0
            || p.size > MAX_BYTES.min(self.ctx.limit * 1048576)
            || p.files > self.ctx.count.min(MAX_FILES)
            || p.hash.len() != 64
            || !valid_sha(&p.hash)
            || p.commits > 256
            || p.branch.len() > 255
            || p.branch.starts_with('-')
            || [&p.head, &p.base, &p.index, &p.work]
                .iter()
                .any(|s| !valid_sha(s))
            || p.remote != repo_id(&self.ctx.project)?
        {
            return Err("Handoff exceeds limits or belongs to another repository.".into());
        }
        git(
            &self.ctx.project,
            &["check-ref-format", &format!("refs/heads/{}", p.branch)],
        )?;
        Ok(())
    }
    fn export(&self, base: &str, id: Uuid) -> Outcome<Value> {
        let _lock = Lease::acquire(&self.home)?;
        if !valid_sha(base) {
            return Err("Missing base.".into());
        }
        if self.ctx.agent && validate_link(&self.home, &self.ctx.project)?["head"] != base {
            return Err("Incorrect outbound base.".into());
        }
        let dir = self.transfer(id)?;
        let record = dir.join("export.json");
        if record.exists() {
            return load(&record);
        }
        let tip = head(&self.repo)?;
        ancestor(&self.repo, base, &tip)?;
        let (staged, working, files, excluded) = self.capture(&dir)?;
        let mut package = Package {
            remote: repo_id(&self.ctx.project)?,
            branch: branch(&self.repo)?,
            head: tip.clone(),
            base: base.into(),
            index: snapshot_commit(&self.repo, &staged, &tip, "Staged files")?,
            work: snapshot_commit(&self.repo, &working, &tip, "Working files")?,
            files,
            excluded,
            commits: git(
                &self.repo,
                &["rev-list", "--count", &format!("{base}..{tip}")],
            )?
            .parse()
            .map_err(|_| "Invalid commit count.")?,
            hash: String::new(),
            size: 0,
        };
        check_history(&self.repo, &self.ctx.project, &package)?;
        if tip != head(&self.repo)? || branch(&self.repo)? != package.branch {
            return Err("Branch changed. Prepare again.".into());
        }
        let i = ref_for(id, "index");
        let w = ref_for(id, "work");
        git(&self.repo, &["update-ref", &i, &package.index, ""])?;
        git(&self.repo, &["update-ref", &w, &package.work, ""])?;
        let file = dir.join("out.bundle");
        git(
            &self.repo,
            &[
                "bundle",
                "create",
                path_str(&file)?,
                &w,
                &i,
                &format!("^{base}"),
            ],
        )?;
        package.size = files::plain(&file)?.len();
        package.hash = fingerprint(&file)?;
        self.package_ok(&package)?;
        save(&record, &package)?;
        if !self.ctx.agent {
            save(&self.home.join("outbound.json"), &package)?;
        }
        Ok(json!(package))
    }
    fn begin(&self, id: Uuid, p: Package) -> Outcome<Value> {
        let _lock = Lease::acquire(&self.home)?;
        self.package_ok(&p)?;
        if self.ctx.agent {
            ancestor(&self.ctx.project, &p.base, "HEAD")?;
            if self.home.join("linked.json").exists()
                && !self.transfer(id)?.join("import.json").exists()
            {
                return Err("Use a new isolated workspace.".into());
            }
        } else {
            let outbound: Package = load(&self.home.join("outbound.json"))?;
            if outbound.head != p.base {
                return Err("Return does not match the sent workspace.".into());
            }
        }
        let dir = self.transfer(id)?;
        let record = dir.join("offer.json");
        if !record.exists() {
            space(&dir, p.size.saturating_mul(3))?;
            save(&record, &p)?;
        }
        if load::<Value>(&record)? != json!(p) {
            return Err("Transfer changed.".into());
        }
        let file = dir.join("in.bundle");
        if !file.exists() {
            io(File::create_new(&file))?;
        }
        Ok(json!({"offset":files::plain(&file)?.len()}))
    }
    fn block(&self, id: Uuid, offset: u64, payload: Option<String>) -> Outcome<Value> {
        let dir = self.transfer(id)?;
        if offset % CHUNK as u64 != 0 {
            return Err("Invalid chunk offset.".into());
        }
        if let Some(payload) = payload {
            let _lock = Lease::acquire(&dir)?;
            let p: Package = load(&dir.join("offer.json"))?;
            let data = STANDARD.decode(payload).map_err(|_| "Invalid chunk.")?;
            let file = dir.join("in.bundle");
            if offset >= p.size || data.len() != CHUNK.min((p.size - offset) as usize) {
                return Err("Invalid chunk size.".into());
            }
            let len = files::plain(&file)?.len();
            if len == offset {
                let mut f = io(File::options().append(true).open(&file))?;
                io(f.write_all(&data))?;
                io(f.sync_data())?;
            } else if len < offset + data.len() as u64 {
                return Err("Resume the interrupted handoff.".into());
            }
            Ok(json!({"offset":offset+data.len()as u64}))
        } else {
            let p: Package = load(&dir.join("export.json"))?;
            if offset >= p.size {
                return Err("Invalid offset.".into());
            }
            let mut f = regular(&dir.join("out.bundle"))?;
            io(f.seek(SeekFrom::Start(offset)))?;
            let mut bytes = vec![0; CHUNK.min((p.size - offset) as usize)];
            io(f.read_exact(&mut bytes))?;
            Ok(json!({"data":STANDARD.encode(bytes)}))
        }
    }
}

fn init(path: &Path, source: &Path) -> Outcome<()> {
    let fmt = git(source, &["rev-parse", "--show-object-format"])?;
    if !matches!(fmt.as_str(), "sha1" | "sha256") {
        return Err("Unsupported object format.".into());
    }
    git(
        path,
        &["init", "--template=", &format!("--object-format={fmt}")],
    )?;
    git(path, &["config", "core.hooksPath", "/dev/null"])?;
    git(path, &["config", "core.longpaths", "true"])?;
    git(path, &["config", "core.symlinks", "false"])?;
    Ok(())
}
fn fetch(repo: &Path, source: &Path, rev: &str) -> Outcome<()> {
    git(
        repo,
        &[
            "fetch",
            "--no-tags",
            "--no-recurse-submodules",
            "--",
            path_str(source)?,
            rev,
        ],
    )?;
    Ok(())
}
fn paths_between(repo: &Path, from: &str, to: &str) -> Outcome<Vec<String>> {
    Ok(git(
        repo,
        &["diff", "--no-renames", "--name-only", "-z", from, to, "--"],
    )?
    .split_terminator('\0')
    .map(str::to_owned)
    .collect())
}
impl Local {
    fn import(&self, id: Uuid) -> Outcome<Value> {
        let _lock = Lease::acquire(&self.home)?;
        let dir = self.transfer(id)?;
        let record = dir.join("import.json");
        if record.exists() {
            return load(&record);
        }
        let p: Package = load(&dir.join("offer.json"))?;
        self.package_ok(&p)?;
        let file = dir.join("in.bundle");
        if files::plain(&file)?.len() != p.size || fingerprint(&file)? != p.hash {
            return Err("Incomplete or damaged bundle. Prepare another handoff.".into());
        }
        let name = if self.ctx.agent {
            task_name(&self.home)?
        } else {
            "ce-ade/incoming".to_owned()
        };
        let repo = child(&dir, &format!("objects-{}", Uuid::new_v4()))?;
        init(&repo, &self.ctx.project)?;
        fetch(&repo, &self.ctx.project, &p.base)?;
        let src = path_str(&file)?;
        git(&repo, &["bundle", "verify", src])?;
        let refs = git(&repo, &["bundle", "list-heads", src])?;
        let index = ref_for(id, "index");
        let work = ref_for(id, "work");
        if refs.lines().count() != 2
            || !refs.lines().any(|l| l == format!("{} {index}", p.index))
            || !refs.lines().any(|l| l == format!("{} {work}", p.work))
        {
            return Err("Unexpected bundle references.".into());
        }
        git(
            &repo,
            &[
                "fetch",
                "--no-tags",
                "--no-recurse-submodules",
                src,
                &format!("{work}:refs/ce-ade/work"),
                &format!("{index}:refs/ce-ade/index"),
            ],
        )?;
        check_history(&repo, &self.ctx.project, &p)?;
        let paths = paths_between(&repo, &p.base, &p.work)?;
        if paths.len() > self.ctx.count {
            return Err("Too many incoming files.".into());
        }
        git(
            &repo,
            &["symbolic-ref", "HEAD", &format!("refs/heads/{name}")],
        )?;
        git(&repo, &["update-ref", "HEAD", &p.head])?;
        let mut result = json!({"head":p.head,"branch":name,"paths":paths});
        if self.ctx.agent {
            if self.home.join("linked.json").exists() || self.work.exists() || self.repo.exists() {
                return Err("Workspace already exists. Use a new one.".into());
            }
            if let Ok(url) = origin(&self.ctx.project) {
                if identity(&url)? != p.remote {
                    return Err("Origin changed.".into());
                }
                git(&repo, &["remote", "add", "origin", &url])?;
            }
            let names = listed(&repo, &p.work, &self.ctx.project)?;
            if names.len() > MAX_FILES {
                return Err("Workspace exceeds 2,000 files.".into());
            }
            let temp = child(&dir, &format!("files-{}", Uuid::new_v4()))?;
            git(&repo, &["read-tree", &p.work])?;
            let work = format!("--work-tree={}", temp.display());
            for chunk in names.chunks(40) {
                let mut args = vec![work.as_str(), "checkout-index", "--"];
                args.extend(chunk.iter().map(String::as_str));
                git(&repo, &args)?;
            }
            collect(Some(&temp), std::slice::from_ref(&temp))?;
            git(&repo, &["read-tree", &p.index])?;
            io(fs::rename(&repo, &self.repo))?;
            io(fs::rename(&temp, &self.work))?;
            save(
                &self.home.join("linked.json"),
                &json!({"head":p.head,"project":self.ctx.project,
                "branch":p.branch,"remote":p.remote,"transfer":id,"work":p.work}),
            )?;
        } else {
            let log = git(
                &repo,
                &[
                    "log",
                    "--format=%H%x09%s",
                    &format!("{}..{}", p.base, p.head),
                ],
            )?;
            result["commits"] = json!(
                log.lines()
                    .map(|s| s.chars().take(220).collect::<String>())
                    .collect::<Vec<_>>()
            );
            result["dirty"] = json!(
                !paths_between(&repo, &p.head, &p.work)?.is_empty()
                    || !paths_between(&repo, &p.head, &p.index)?.is_empty()
            );
            io(fs::rename(&repo, dir.join("Incoming")))?;
        }
        save(&record, &result)?;
        Ok(result)
    }
}

#[derive(Serialize, Deserialize)]
struct Plan {
    token: Uuid,
    method: String,
    branch: String,
    target: String,
    index: String,
    tree: String,
    start: String,
}
fn conflicts(repo: &Path) -> Outcome<Vec<String>> {
    Ok(
        git(repo, &["diff", "--name-only", "--diff-filter=U", "-z"])?
            .split_terminator('\0')
            .map(str::to_owned)
            .collect(),
    )
}
fn isolated(repo: &Path, args: &[&str]) -> Outcome<String> {
    let mut argv = vec![
        "-c",
        "user.name=ce-ade",
        "-c",
        "user.email=workspace@localhost",
    ];
    argv.extend_from_slice(args);
    git(repo, &argv)
}
impl Local {
    fn review(
        &self,
        id: Uuid,
        method: String,
        commit: Option<String>,
        paths: Option<Vec<String>>,
    ) -> Outcome<Value> {
        let _lock = Lease::acquire(&self.ctx.project)?;
        if !matches!(
            method.as_str(),
            "apply" | "merge" | "squash" | "pick" | "ff"
        ) {
            return Err("Unknown integration method.".into());
        }
        let dir = self.transfer(id)?;
        let incoming = dir.join("Incoming");
        let p: Package = load(&dir.join("offer.json"))?;
        self.package_ok(&p)?;
        check_history(&incoming, &self.ctx.project, &p)?;
        let outbound: Package = load(&self.home.join("outbound.json"))?;
        if outbound.head != p.base {
            return Err("Wrong workspace base.".into());
        }
        let target = head(&self.repo)?;
        let target_name = branch(&self.repo)?;
        let token = Uuid::new_v4();
        let scratch = child(&dir, &token.to_string())?;
        let (index, tree, _, _) = self.capture(&scratch)?;
        init(&scratch, &self.repo)?;
        fetch(&scratch, &incoming, "refs/ce-ade/work")?;
        fetch(&scratch, &incoming, "refs/ce-ade/index")?;
        let start = if method == "apply" {
            let current = snapshot_commit(&self.repo, &tree, &outbound.work, "Controller")?;
            git(
                &self.repo,
                &["update-ref", &ref_for(token, "controller"), &current, ""],
            )?;
            fetch(&scratch, &self.repo, &ref_for(token, "controller"))?;
            current
        } else {
            clean(&self.repo)?;
            if !paths_between(&incoming, &p.head, &p.work)?.is_empty()
                || !paths_between(&incoming, &p.head, &p.index)?.is_empty()
            {
                return Err("Agent has uncommitted edits. Apply as edits or commit them on the Agent first.".into());
            }
            fetch(&scratch, &self.repo, &target)?;
            target.clone()
        };
        git(&scratch, &["checkout", "--detach", &start])?;
        let result = match method.as_str() {
            "apply" => {
                let mut work = p.work.clone();
                if let Some(selected) = paths {
                    if selected.is_empty()
                        || selected.len() > MAX_FILES
                        || selected.iter().any(|n| !self.valid(n))
                    {
                        return Err("Choose eligible files.".into());
                    }
                    let idx = scratch.join(".git").join("selection");
                    run(&scratch, Some(&idx), &["read-tree", &outbound.work])?;
                    let diff = paths_between(&scratch, &outbound.work, &p.work)?;
                    for path in selected {
                        if !diff.contains(&path) {
                            return Err("Selection changed.".into());
                        }
                        run(&scratch, Some(&idx), &["reset", "-q", &p.work, "--", &path])?;
                    }
                    work = String::from_utf8(run(&scratch, Some(&idx), &["write-tree"])?)
                        .map_err(|_| "Invalid tree.")?
                        .trim()
                        .to_owned();
                }
                let other = snapshot_commit(
                    &scratch,
                    &git(&scratch, &["rev-parse", &format!("{work}^{{tree}}")])?,
                    &outbound.work,
                    "Agent",
                )?;
                isolated(&scratch, &["merge", "--no-commit", "--no-ff", &other])
            }
            "pick" => {
                let rev = commit.filter(|s| valid_sha(s)).ok_or("Choose a commit.")?;
                if !git(&scratch, &["rev-list", &format!("{}..{}", p.base, p.head)])?
                    .lines()
                    .any(|s| s == rev)
                {
                    return Err("Choose an incoming commit.".into());
                }
                isolated(&scratch, &["cherry-pick", "--no-commit", &rev])
            }
            "ff" => {
                ancestor(&scratch, &target, &p.head)?;
                git(&scratch, &["merge", "--ff-only", &p.head])
            }
            "squash" => isolated(&scratch, &["merge", "--squash", &p.head]),
            _ => isolated(&scratch, &["merge", "--no-ff", "--no-commit", &p.head]),
        };
        if let Err(e) = result {
            if conflicts(&scratch)?.is_empty() {
                return Err(e);
            }
        }
        let plan = Plan {
            token,
            method,
            branch: target_name,
            target,
            index,
            tree,
            start,
        };
        save(&scratch.join(".git/plan.json"), &plan)?;
        self.summary(&scratch, &plan, &p)
    }
    fn summary(&self, repo: &Path, plan: &Plan, p: &Package) -> Outcome<Value> {
        let unresolved = conflicts(repo)?;
        let mut files = git(
            repo,
            &[
                "diff",
                "--cached",
                "--name-only",
                "--no-renames",
                "-z",
                &plan.start,
                "--",
            ],
        )?
        .split_terminator('\0')
        .map(str::to_owned)
        .collect::<Vec<_>>();
        for name in &unresolved {
            if !files.contains(name) {
                files.push(name.clone());
            }
        }
        if files.iter().any(|n| !self.valid(n)) {
            return Err("Integration touches protected files.".into());
        }
        let mut result = json!({"token":plan.token,"target":plan.target,"branch":plan.branch,"method":plan.method,
            "conflicts":unresolved,"paths":files,"folder":repo,"head":p.head});
        if unresolved.is_empty() {
            let tree = git(repo, &["write-tree"])?;
            result["tree"] = json!(tree);
            if !repo.join(".git/reviewed.json").exists() {
                save(&repo.join(".git/reviewed.json"), &result)?;
            }
        }
        Ok(result)
    }
    fn review_path(
        &self,
        id: Uuid,
        token: Uuid,
        path: &str,
        resolve: Option<Option<String>>,
    ) -> Outcome<Value> {
        let dir = self.transfer(id)?;
        let repo = dir.join(token.to_string());
        let _lock = Lease::acquire(&repo)?;
        let plan: Plan = load(&repo.join(".git/plan.json"))?;
        let p: Package = load(&dir.join("offer.json"))?;
        let review = self.summary(&repo, &plan, &p)?;
        if !review["paths"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|r| r == path))
        {
            return Err("Invalid review path.".into());
        }
        let conflict = conflicts(&repo)?.iter().any(|s| s == path);
        if let Some(text) = resolve {
            if !conflict {
                return Err("Conflict already resolved.".into());
            }
            let file = repo.join(path);
            if folder(file.parent().ok_or("No parent.")?)? != file.parent().unwrap() {
                return Err("Folder changed.".into());
            }
            if file.exists() {
                regular(&file)?;
            }
            if let Some(body) = text {
                if body.len() > TEXT_LIMIT {
                    return Err("Resolution too large.".into());
                }
                io(fs::write(file, body))?;
            } else if file.exists() {
                io(fs::remove_file(file))?;
            }
            git(&repo, &["add", "-A", "--", path])?;
            return self.summary(&repo, &plan, &p);
        }
        let show = |stage: &str| {
            run(
                &repo,
                None,
                &["show", "--no-textconv", &format!(":{stage}:{path}")],
            )
            .ok()
            .and_then(text_body)
        };
        Ok(if conflict {
            json!({"base":show("1"),"controller":show("2"),"agent":show("3"),"conflict":true})
        } else {
            json!({"text":self.review_path_unlocked(&repo,&plan,path)?})
        })
    }
    // The client chooses ordinal positions only. Rebuild the patch from the
    // reviewed Git objects and give the narrower review its own approval token.
    fn hunks(&self, id: Uuid, token: Uuid, path: &str, selected: &[usize]) -> Outcome<Value> {
        let dir = self.transfer(id)?;
        let repo = dir.join(token.to_string());
        let _lock = Lease::acquire(&repo)?;
        let data = repo.join(".git");
        let mut plan: Plan = load(&data.join("plan.json"))?;
        let p: Package = load(&dir.join("offer.json"))?;
        let prior: Value = load(&data.join("reviewed.json"))?;
        if plan.method != "apply"
            || !self.valid(path)
            || self.summary(&repo, &plan, &p)? != prior
            || data.join("pending.json").exists()
        {
            return Err("Prepare a new edits review first.".into());
        }
        let result = self.review_path_unlocked(&repo, &plan, path)?;
        let diff = result.as_str().ok_or("Choose a text diff.")?;
        let mut sections = Vec::<String>::new();
        let mut header = String::new();
        for line in diff.split_inclusive('\n') {
            if line.starts_with("@@ ") {
                sections.push(String::new());
            }
            if let Some(last) = sections.last_mut() {
                last.push_str(line)
            } else {
                header.push_str(line)
            }
        }
        if sections.len() < 2
            || selected.is_empty()
            || selected.iter().any(|i| *i >= sections.len())
            || header.contains("/dev/null")
            || header.contains("old mode ")
        {
            return Err("Select hunks from a modified text file.".into());
        }
        plan.token = Uuid::new_v4();
        let scratch = child(&dir, &plan.token.to_string())?;
        init(&scratch, &self.repo)?;
        let index = data.join(plan.token.to_string());
        run(
            &repo,
            Some(&index),
            &[
                "read-tree",
                prior["tree"].as_str().ok_or("Missing reviewed tree.")?,
            ],
        )?;
        run(
            &repo,
            Some(&index),
            &["reset", "-q", &plan.start, "--", path],
        )?;
        let patch = index.with_extension("patch");
        for (n, hunk) in sections.iter().enumerate() {
            if selected.contains(&n) {
                header.push_str(hunk);
            }
        }
        io(fs::write(&patch, header))?;
        run(
            &repo,
            Some(&index),
            &[
                "apply",
                "--cached",
                "--whitespace=nowarn",
                path_str(&patch)?,
            ],
        )?;
        let tree = String::from_utf8(run(&repo, Some(&index), &["write-tree"])?)
            .map_err(|_| "Invalid tree.")?;
        let commit = snapshot_commit(&repo, tree.trim(), &plan.start, "Selected hunks")?;
        let name = ref_for(plan.token, "selection");
        git(&repo, &["update-ref", &name, &commit, ""])?;
        fetch(&scratch, &repo, &name)?;
        git(&scratch, &["checkout", "--detach", &plan.start])?;
        git(&scratch, &["read-tree", "-m", "-u", &plan.start, &commit])?;
        save(&scratch.join(".git/plan.json"), &plan)?;
        self.summary(&scratch, &plan, &p)
    }
    fn review_path_unlocked(&self, repo: &Path, plan: &Plan, path: &str) -> Outcome<Value> {
        Ok(json!(text_body(run(
            repo,
            None,
            &[
                "diff",
                "--cached",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                &plan.start,
                "--",
                path
            ]
        )?)))
    }
    fn apply(&self, id: Uuid, token: Uuid) -> Outcome<Value> {
        let _lock = Lease::acquire(&self.repo)?;
        let dir = self.transfer(id)?;
        let repo = dir.join(token.to_string());
        let data = repo.join(".git");
        let receipt = data.join("applied.json");
        if receipt.exists() {
            return load(&receipt);
        }
        if data.join("pending.json").exists() {
            return Err(
                "Outcome uncertain. Inspect your checkout before starting a new review.".into(),
            );
        }
        let plan: Plan = load(&data.join("plan.json"))?;
        let reviewed: Value = load(&data.join("reviewed.json"))?;
        let p: Package = load(&dir.join("offer.json"))?;
        self.package_ok(&p)?;
        let tree = git(&repo, &["write-tree"])?;
        if reviewed["tree"] != tree
            || self.summary(&repo, &plan, &p)? != reviewed
            || plan.token != token
        {
            return Err("Review changed. Prepare a new review.".into());
        }
        let check = || -> Outcome<()> {
            let (index, working, _, _) = self.capture(&data)?;
            if branch(&self.repo)? != plan.branch
                || head(&self.repo)? != plan.target
                || index != plan.index
                || working != plan.tree
            {
                return Err("Controller changed. Review again before applying.".into());
            }
            Ok(())
        };
        check()?;
        let result = if plan.method == "apply" {
            let patch = data.join("incoming.patch");
            let bytes = run(
                &repo,
                None,
                &[
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--binary",
                    "--no-renames",
                    &plan.start,
                    &tree,
                ],
            )?;
            if bytes.is_empty() {
                return Err("Nothing to apply.".into());
            }
            io(fs::write(&patch, bytes))?;
            let file = path_str(&patch)?;
            git(
                &self.repo,
                &["apply", "--check", "--whitespace=nowarn", file],
            )?;
            check()?;
            save(&data.join("pending.json"), &reviewed)?;
            git(&self.repo, &["apply", "--whitespace=nowarn", file])?;
            json!({"head":plan.target,"applied":true})
        } else {
            let sha = if plan.method == "ff" {
                p.head.clone()
            } else {
                let mut args = vec!["commit-tree", &tree, "-p", &plan.target];
                if plan.method == "merge" {
                    args.extend(["-p", &p.head]);
                }
                args.extend(["-m", "Integrate reviewed Agent changes"]);
                isolated(&repo, &args)?
            };
            git(&repo, &["update-ref", "refs/ce-ade/result", &sha])?;
            fetch(&self.repo, &repo, "refs/ce-ade/result")?;
            clean(&self.repo)?;
            check()?;
            if git(&self.repo, &["rev-parse", &format!("{sha}^{{tree}}")])? != tree {
                return Err("Result changed.".into());
            }
            save(&data.join("pending.json"), &reviewed)?;
            git(
                &self.repo,
                &["merge", "--ff-only", "--no-overwrite-ignore", &sha],
            )?;
            if head(&self.repo)? != sha {
                return Err("Check the result before continuing.".into());
            }
            json!({"head":sha,"applied":true})
        };
        save(&receipt, &result)?;
        Ok(result)
    }
}

impl Local {
    fn execute(&self, action: Action) -> Outcome<Value> {
        if self.ctx.agent
            && !matches!(
                action,
                Action::Info
                    | Action::Status { .. }
                    | Action::Begin { .. }
                    | Action::Write { .. }
                    | Action::Import { .. }
            )
        {
            validate_link(&self.home, &self.ctx.project)?;
        }
        match action {
            Action::Info => local_info(&self.ctx.project),
            Action::Status { since } => self.status(since),
            Action::List { path, offset } => self.list(&path, offset),
            Action::Preview { path, view } => self.preview(&path, &view),
            Action::Export { base, transfer } => self.export(&base, transfer),
            Action::Read { transfer, offset } => self.block(transfer, offset, None),
            Action::Begin { transfer, package } => self.begin(transfer, package),
            Action::Write {
                transfer,
                offset,
                data,
            } => self.block(transfer, offset, Some(data)),
            Action::Import { transfer } => self.import(transfer),
            Action::Review {
                transfer,
                method,
                commit,
                paths,
            } if !self.ctx.agent => self.review(transfer, method, commit, paths),
            Action::Inspect {
                transfer,
                token,
                path,
            } if !self.ctx.agent => self.review_path(transfer, token, &path, None),
            Action::Resolve {
                transfer,
                token,
                path,
                text,
            } if !self.ctx.agent => self.review_path(transfer, token, &path, Some(text)),
            Action::Hunks {
                transfer,
                token,
                path,
                selected,
            } if !self.ctx.agent => self.hunks(transfer, token, &path, &selected),
            Action::Apply { transfer, token } if !self.ctx.agent => self.apply(transfer, token),
            _ => Err("Review changes on the Controller.".into()),
        }
    }
}
#[tauri::command]
pub async fn computer_workspace(
    window: tauri::Webview,
    app: tauri::AppHandle,
    context: Context,
    action: Action,
) -> Outcome<Value> {
    main_window(&window)?;
    crate::blocking(move || {
        let local = Local::new(context)?;
        if let Action::Verify {
            transfer,
            token,
            check,
        } = action
        {
            if local.ctx.agent {
                return Err("Verification requires local approval.".into());
            }
            let dir = local.transfer(transfer)?.join(token.to_string());
            let _lock = Lease::acquire(&dir)?;
            let reviewed: Value = load(&dir.join(".git/reviewed.json"))?;
            let unchanged = || -> Outcome<()> {
                if reviewed["tree"] != git(&dir, &["write-tree"])?
                    || !git(&dir, &["diff", "--name-only"])?.is_empty()
                {
                    return Err(
                        "Review changed. Prepare another integration before checking.".into(),
                    );
                }
                Ok(())
            };
            unchanged()?;
            let project = path_str(&local.ctx.project)?;
            let (_, task) = workflow::eligible(project)?
                .into_iter()
                .find(|(id, _)| id == &check)
                .ok_or("Select an unchanged project check.")?;
            let op = Operation {
                stopped: AtomicBool::new(false),
                body: Mutex::new(Body::Running),
            };
            if let Some(reason) =
                workflow::run_project_check(&app, project, &dir, &token.to_string(), &op, task)?
            {
                return Err(reason);
            }
            unchanged()?;
            return Ok(json!({"passed":true}));
        }
        local.execute(action)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pair(root: &Path) -> (Local, Local, String) {
        let make = |agent| {
            Local::new(Context {
                project: child(root, if agent { "agent" } else { "controller" }).unwrap(),
                inbox: child(root, "inbox").unwrap(),
                slot: Uuid::new_v4(),
                peer: Uuid::new_v4(),
                agent,
                count: 500,
                limit: 100,
            })
            .unwrap()
        };
        let c = make(false);
        let a = make(true);
        git(&c.repo, &["init", "-b", "main"]).unwrap();
        fs::write(c.repo.join("README.md"), "base\n").unwrap();
        git(&c.repo, &["add", "README.md"]).unwrap();
        isolated(&c.repo, &["commit", "-m", "base"]).unwrap();
        let base = head(&c.repo).unwrap();
        init(&a.ctx.project, &c.repo).unwrap();
        fetch(&a.ctx.project, &c.repo, &base).unwrap();
        git(&a.ctx.project, &["checkout", "-B", "main", &base]).unwrap();
        (c, a, base)
    }
    fn send(from: &Local, to: &Local, base: &str) -> Uuid {
        let id = Uuid::new_v4();
        let p: Package = serde_json::from_value(from.export(base, id).unwrap()).unwrap();
        assert_eq!(to.begin(id, p.clone()).unwrap()["offset"], 0);
        let mut offset = 0;
        while offset < p.size {
            let data = from.block(id, offset, None).unwrap()["data"]
                .as_str()
                .unwrap()
                .to_owned();
            to.block(id, offset, Some(data)).unwrap();
            offset += CHUNK.min((p.size - offset) as usize) as u64;
            assert_eq!(to.begin(id, p.clone()).unwrap()["offset"], offset);
        }
        let first = to.import(id).unwrap();
        assert_eq!(first, to.import(id).unwrap());
        id
    }
    #[cfg(windows)]
    #[test]
    fn short_transfer_paths_preserve_session_boundaries_and_legacy_receipts() {
        let temp = tempfile::tempdir().unwrap();
        let (mut c, _, _) = pair(temp.path());
        let id = Uuid::new_v4();
        let old = child(&c.home, &format!("transfer-{id}")).unwrap();
        assert_eq!(c.transfer(id).unwrap(), old);

        let next = Uuid::new_v4();
        let dir = c.transfer(next).unwrap();
        assert_eq!(dir.parent(), c.home.parent());
        assert_eq!(dir, c.transfer(next).unwrap());
        c.ctx.slot = Uuid::new_v4();
        let other = Local::new(c.ctx).unwrap();
        assert_ne!(dir, other.transfer(next).unwrap());
    }

    #[test]
    fn round_trip_preserves_partial_index_and_refuses_stale_review() {
        let temp = tempfile::tempdir().unwrap();
        let (c, a, base) = pair(temp.path());
        let file = c.repo.join("README.md");
        fs::write(&file, "staged\n").unwrap();
        git(&c.repo, &["add", "README.md"]).unwrap();
        fs::write(&file, "unsaved on disk\n").unwrap();
        fs::write(c.repo.join("new.txt"), "local\n").unwrap();
        fs::write(c.repo.join(".env"), "excluded").unwrap();
        send(&c, &a, &base);
        assert!(!a.work.join(".env").exists());
        assert_eq!(git(&a.repo, &["show", ":README.md"]).unwrap(), "staged");
        assert_eq!(
            fs::read_to_string(a.work.join("README.md")).unwrap(),
            "unsaved on disk\n"
        );
        fs::write(a.work.join("README.md"), "return\n").unwrap();
        let s = a.status(None).unwrap();
        assert_eq!(
            a.status(Some(s["revision"].as_str().unwrap().into()))
                .unwrap()
                .as_object()
                .unwrap()
                .len(),
            1
        );
        assert!(a.preview("../README.md", "file").is_err());
        let id = send(&a, &c, &base);
        let review = || {
            serde_json::from_value(
                c.review(id, "apply".into(), None, None).unwrap()["token"].clone(),
            )
            .unwrap()
        };
        let token = review();
        fs::write(c.repo.join("new.txt"), "later\n").unwrap();
        assert!(c.apply(id, token).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "unsaved on disk\n");
        let token = review();
        let r = c.apply(id, token).unwrap();
        assert_eq!(c.apply(id, token).unwrap(), r);
        assert_eq!(git(&c.repo, &["show", ":README.md"]).unwrap(), "staged");
        assert_eq!(fs::read_to_string(&file).unwrap(), "return\n");
        assert_eq!(
            fs::read_to_string(c.repo.join("new.txt")).unwrap(),
            "later\n"
        );
    }
    #[test]
    fn preserves_unpublished_commit_and_fast_forwards_after_review() {
        let temp = tempfile::tempdir().unwrap();
        let (c, a, base) = pair(temp.path());
        fs::write(c.repo.join("README.md"), "unpushed\n").unwrap();
        isolated(&c.repo, &["commit", "-am", "local"]).unwrap();
        let tip = head(&c.repo).unwrap();
        send(&c, &a, &base);
        assert_eq!(head(&a.repo).unwrap(), tip);
        fs::write(a.work.join("README.md"), "returned\n").unwrap();
        isolated(&a.repo, &[&a.work_arg(), "commit", "-am", "agent"]).unwrap();
        let new = head(&a.repo).unwrap();
        let id = send(&a, &c, &tip);
        let review = c.review(id, "ff".into(), None, None).unwrap();
        assert_eq!(head(&c.repo).unwrap(), tip);
        c.apply(id, serde_json::from_value(review["token"].clone()).unwrap())
            .unwrap();
        assert_eq!(head(&c.repo).unwrap(), new);
    }
    #[test]
    fn integration_conflict_is_resolved_in_isolation() {
        let temp = tempfile::tempdir().unwrap();
        let (c, a, base) = pair(temp.path());
        send(&c, &a, &base);
        fs::write(a.work.join("README.md"), "agent\n").unwrap();
        isolated(&a.repo, &[&a.work_arg(), "commit", "-am", "agent"]).unwrap();
        let other = head(&a.repo).unwrap();
        let incoming = send(&a, &c, &base);
        fs::write(c.repo.join("README.md"), "controller\n").unwrap();
        isolated(&c.repo, &["commit", "-am", "local"]).unwrap();
        let current = head(&c.repo).unwrap();
        assert!(c.review(incoming, "ff".into(), None, None).is_err());
        for mode in ["pick", "squash", "merge"] {
            let v = c
                .review(incoming, mode.into(), Some(other.clone()), None)
                .unwrap();
            let token = serde_json::from_value(v["token"].clone()).unwrap();
            assert_eq!(v["conflicts"], json!(["README.md"]));
            assert!(c.apply(incoming, token).is_err());
            let sides = c.review_path(incoming, token, "README.md", None).unwrap();
            assert_eq!(sides["base"], "base\n");
            assert_eq!(sides["agent"], "agent\n");
            assert_eq!(sides["controller"], "controller\n");
            let ready = c
                .review_path(
                    incoming,
                    token,
                    "README.md",
                    Some(Some("resolved\n".into())),
                )
                .unwrap();
            assert_eq!(ready["conflicts"], json!([]));
            assert_eq!(head(&c.repo).unwrap(), current);
            if mode == "merge" {
                c.apply(incoming, token).unwrap();
                assert_eq!(
                    git(&c.repo, &["show", "-s", "--format=%P", "HEAD"]).unwrap(),
                    format!("{current} {other}")
                );
                assert_eq!(
                    fs::read_to_string(c.repo.join("README.md")).unwrap(),
                    "resolved\n"
                );
            }
        }
    }
    #[test]
    fn partial_hunks_get_a_new_review_token_and_leave_the_index_alone() {
        let temp = tempfile::tempdir().unwrap();
        let (c, a, base) = pair(temp.path());
        let original = (0..24).map(|i| format!("line {i}\n")).collect::<String>();
        fs::write(c.repo.join("README.md"), &original).unwrap();
        send(&c, &a, &base);
        fs::write(
            a.work.join("README.md"),
            original
                .replace("line 0\n", "first\n")
                .replace("line 23\n", "last\n"),
        )
        .unwrap();
        let id = send(&a, &c, &base);
        let old = c.review(id, "apply".into(), None, None).unwrap();
        let token = serde_json::from_value(old["token"].clone()).unwrap();
        let next = c.hunks(id, token, "README.md", &[1]).unwrap();
        assert_ne!(next["token"], old["token"]);
        c.apply(id, serde_json::from_value(next["token"].clone()).unwrap())
            .unwrap();
        assert_eq!(
            fs::read_to_string(c.repo.join("README.md")).unwrap(),
            original.replace("line 23\n", "last\n")
        );
        assert_eq!(git(&c.repo, &["show", ":README.md"]).unwrap(), "base");
    }
    #[test]
    fn selected_file_apply_keeps_unselected_edit_and_deletion_separate() {
        let temp = tempfile::tempdir().unwrap();
        let (c, a, base) = pair(temp.path());
        send(&c, &a, &base);
        fs::remove_file(a.work.join("README.md")).unwrap();
        fs::write(a.work.join("new.txt"), "agent\n").unwrap();
        let incoming = send(&a, &c, &base);
        let v = c
            .review(incoming, "apply".into(), None, Some(vec!["new.txt".into()]))
            .unwrap();
        assert_eq!(v["paths"], json!(["new.txt"]));
        c.apply(
            incoming,
            serde_json::from_value(v["token"].clone()).unwrap(),
        )
        .unwrap();
        assert!(c.repo.join("README.md").is_file());
        assert!(c.repo.join("new.txt").is_file());
    }
    #[test]
    fn rejects_a_secret_even_if_deleted_by_a_later_commit() {
        let temp = tempfile::tempdir().unwrap();
        let (c, _, base) = pair(temp.path());
        fs::write(c.repo.join(".env"), "private").unwrap();
        git(&c.repo, &["add", "-f", ".env"]).unwrap();
        isolated(&c.repo, &["commit", "-m", "unsafe"]).unwrap();
        git(&c.repo, &["rm", ".env"]).unwrap();
        isolated(&c.repo, &["commit", "-m", "delete"]).unwrap();
        assert!(
            c.export(&base, Uuid::new_v4())
                .unwrap_err()
                .contains("Protected")
        );
    }
}
