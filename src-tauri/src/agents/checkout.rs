//! Which turns are editing which checkout. A turn may share its checkout or wait for the others.
//! Turns that cannot edit never wait.
use super::{Path, PathBuf, PromptRequest};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

pub(super) const WAITING: &str = "Waiting for another chat to finish editing this project. To run chats at the same time, change Parallel chats in Settings > AI Agent.\n";

#[derive(Clone, Debug, PartialEq, Eq)]
struct Root {
    path: PathBuf,
    /// A Git checkout. Two of these are separate even when one folder holds the other.
    repo: bool,
}

impl Root {
    fn of(path: &Path) -> Self {
        let real = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        // A linked worktree has a `.git` file, so each worktree is its own checkout.
        match real.ancestors().find(|dir| dir.join(".git").exists()) {
            Some(dir) => Self { path: dir.to_path_buf(), repo: true },
            None => Self { path: real, repo: false },
        }
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.path == other.path
            || !(self.repo && other.repo)
                && (self.path.starts_with(&other.path) || other.path.starts_with(&self.path))
    }
}

fn can_edit(request: &PromptRequest) -> bool {
    !matches!(request.work_mode.as_deref(), Some("plan" | "ask"))
        && crate::app_settings::normalize_permission_mode(&request.permission_mode) != "read-project-strict"
}

fn roots(request: &PromptRequest) -> Vec<Root> {
    if !can_edit(request) {
        return Vec::new();
    }
    let mut paths = request.checkout_roots();
    paths.extend(request.additional_projects.iter().filter(|p| !p.read_only()).map(|p| PathBuf::from(&p.path)));
    paths.iter().map(|path| Root::of(path)).collect()
}

struct Entry {
    id: u64,
    roots: Vec<Root>,
}

#[derive(Default)]
struct Queue {
    next: u64,
    /// Arrival order. An entry may run once no earlier entry overlaps it, so turns that
    /// need several checkouts cannot deadlock and nobody can jump ahead.
    entries: Vec<Entry>,
}

static QUEUE: Mutex<Queue> = Mutex::new(Queue { next: 0, entries: Vec::new() });
static FREED: Condvar = Condvar::new();

fn queue() -> std::sync::MutexGuard<'static, Queue> {
    QUEUE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Held for the whole turn. Dropping it lets the next writer start.
pub(crate) struct Lease(Option<u64>);

impl Drop for Lease {
    fn drop(&mut self) {
        if let Some(id) = self.0 {
            queue().entries.retain(|entry| entry.id != id);
            FREED.notify_all();
        }
    }
}

/// Waits for earlier writers, unless the turn shares its checkout. `waiting` runs once if it has to wait.
/// A sharing turn is still listed, so one that does not share waits for it.
pub(super) fn acquire(
    request: &PromptRequest,
    waiting: impl FnOnce(),
    stopped: impl Fn() -> bool,
) -> Result<Lease, String> {
    wait_for(roots(request), request.share_checkout, waiting, stopped)
}

fn wait_for(roots: Vec<Root>, share: bool, waiting: impl FnOnce(), stopped: impl Fn() -> bool) -> Result<Lease, String> {
    if roots.is_empty() {
        return Ok(Lease(None));
    }
    let mut waiting = Some(waiting);
    let mut state = queue();
    let id = state.next;
    state.next += 1;
    state.entries.push(Entry { id, roots });
    // Created before waiting, so a cancelled turn also leaves the queue.
    let lease = Lease(Some(id));
    if share {
        return Ok(lease);
    }
    loop {
        let position = state.entries.iter().position(|entry| entry.id == id).expect("queued entry");
        let (earlier, rest) = state.entries.split_at(position);
        let blocked = earlier.iter().any(|entry| {
            entry.roots.iter().any(|a| rest[0].roots.iter().any(|b| a.overlaps(b)))
        });
        if !blocked {
            return Ok(lease);
        }
        if let Some(waiting) = waiting.take() {
            drop(state);
            waiting();
            state = queue();
            continue;
        }
        if stopped() {
            // The lease takes this lock when it drops.
            drop(state);
            return Err("Turn cancelled.".into());
        }
        state = FREED.wait_timeout(state, Duration::from_millis(200)).unwrap_or_else(|e| e.into_inner()).0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, mpsc};

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("checkout-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn repo(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(path.join(".git")).unwrap();
            fs::create_dir_all(path.join("src")).unwrap();
            path
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    fn request(project: &Path, mode: &str) -> PromptRequest {
        serde_json::from_value(serde_json::json!({
            "turnId": "t", "project": project, "agent": "codex", "session": "s",
            "prompt": "p", "permissionMode": mode
        })).unwrap()
    }
    fn now(request: &PromptRequest) -> Result<Lease, String> {
        acquire(request, || {}, || true)
    }

    #[test]
    fn a_second_writer_waits_and_readers_do_not() {
        let dir = Folder::new();
        let repo = dir.repo("a");
        let first = now(&request(&repo, "edit-project-ask")).unwrap();
        // The same checkout opened through a subfolder is still the same checkout.
        assert!(now(&request(&repo.join("src"), "full-access")).is_err());
        assert!(now(&request(&repo, "policy")).is_err());
        let mut plan = request(&repo, "full-access");
        plan.work_mode = Some("plan".into());
        for reader in [request(&repo, "read-project-strict"), request(&repo, "unknown"), plan] {
            now(&reader).unwrap();
        }
        now(&request(&dir.repo("b"), "full-access")).unwrap();
        drop(first);
        now(&request(&repo, "edit-project-ask")).unwrap();
    }

    #[test]
    fn sharing_writers_run_together_and_others_wait_for_all_of_them() {
        let dir = Folder::new();
        let repo = dir.repo("a");
        let mut shared = request(&repo, "full-access");
        shared.share_checkout = true;
        let exclusive = request(&repo, "full-access");
        let first = now(&shared).unwrap();
        let second = now(&shared).unwrap();
        assert!(now(&exclusive).is_err());
        drop(first);
        assert!(now(&exclusive).is_err());
        drop(second);
        let _alone = now(&exclusive).unwrap();
        now(&shared).unwrap();
    }

    #[test]
    fn worktrees_are_separate_but_plain_parents_are_not() {
        let dir = Folder::new();
        let repo = dir.repo("a");
        let tree = repo.join("trees/one");
        fs::create_dir_all(&tree).unwrap();
        fs::write(tree.join(".git"), "gitdir: elsewhere").unwrap();
        let primary = request(&repo, "edit-project-ask");
        let mut linked = primary.clone();
        linked.worktree = Some(tree.to_string_lossy().into_owned());
        let _primary = now(&primary).unwrap();
        let _linked = now(&linked).unwrap();
        assert!(now(&linked).is_err());
        let main = Root::of(&repo);
        assert!(!main.overlaps(&Root::of(&tree)));
        let parent = Root { path: dir.0.canonicalize().unwrap(), repo: false };
        assert!(parent.overlaps(&main) && main.overlaps(&parent));
        assert!(!Root { path: dir.0.canonicalize().unwrap().join("ab"), repo: false }.overlaps(&main));
    }

    #[test]
    fn managed_chats_edit_the_same_file_independently() {
        use crate::git::{command::git, worktrees};
        let dir = Folder::new();
        let repo = dir.0.join("primary");
        fs::create_dir(&repo).unwrap();
        let repo = crate::files::display_path(&repo.canonicalize().unwrap());
        let project = repo.to_str().unwrap();
        git(&repo, &["init", "-b", "main"]).unwrap();
        fs::write(repo.join("shared.txt"), "committed").unwrap();
        git(&repo, &["add", "shared.txt"]).unwrap();
        git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
            "-c", "commit.gpgSign=false", "commit", "-m", "base"]).unwrap();
        fs::write(repo.join("shared.txt"), "unsaved primary edits").unwrap();

        let make_chat = |branch: &str| {
            let folder = format!("worktree-{branch}");
            let path = worktrees::create(project, ".", &folder, branch, Some("HEAD".into())).unwrap();
            let mut chat = request(&repo, "edit-project-ask");
            chat.session = branch.into();
            chat.worktree = Some(worktrees::chat_directory(project, &path).unwrap());
            chat
        };
        let mut a = make_chat("fix-focus");
        let mut b = make_chat("fix-focus-2");
        let edit = |chat: &PromptRequest| {
            let cwd = Path::new(chat.cwd());
            assert_eq!(git(cwd, &["branch", "--show-current"]).unwrap().trim(), chat.session);
            assert_eq!(fs::read_to_string(cwd.join("shared.txt")).unwrap(), "committed");
            fs::write(cwd.join("shared.txt"), &chat.session).unwrap();
        };
        {
            let _first = now(&a).unwrap();
            let _second = now(&b).unwrap();
            assert!(now(&a).is_err());
            std::thread::scope(|scope| {
                scope.spawn(|| edit(&a));
                scope.spawn(|| edit(&b));
            });
        }
        for chat in [&a, &b] {
            let cwd = worktrees::chat_directory(project, chat.cwd()).unwrap();
            assert_eq!(fs::read_to_string(Path::new(&cwd).join("shared.txt")).unwrap(), chat.session);
            let mut follow_up = chat.clone();
            for path in ["shared.txt".to_owned(), repo.join("shared.txt").to_string_lossy().into_owned()] {
                follow_up.rule_paths = vec![path];
                let prompt = super::super::simple::input(&follow_up).unwrap();
                assert!(prompt.contains(&chat.session));
                assert!(!prompt.contains("unsaved primary edits"));
            }
        }
        assert_eq!(fs::read_to_string(repo.join("shared.txt")).unwrap(), "unsaved primary edits");
        assert_eq!(git(&repo, &["branch", "--show-current"]).unwrap().trim(), "main");

        // Separate worktrees still contend when both chats may edit a shared project.
        let shared = dir.repo("shared");
        let extra = |access: &str| serde_json::from_value(serde_json::json!({
            "id": "shared", "path": shared, "access": access
        })).unwrap();
        a.additional_projects = vec![extra("edit")];
        let _writer = now(&a).unwrap();
        b.additional_projects = vec![extra("edit")];
        assert!(now(&b).is_err());
        b.additional_projects = vec![extra("read")];
        now(&b).unwrap();
    }

    #[test]
    fn waiting_writers_run_one_at_a_time_and_a_cancelled_one_leaves() {
        let dir = Folder::new();
        let repo = dir.repo("a");
        let first = now(&request(&repo, "full-access")).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let (told, waits) = mpsc::channel();
        let cancelled = std::thread::spawn({
            let (request, stop, told) = (request(&repo, "full-access"), stop.clone(), told.clone());
            move || acquire(&request, || told.send(()).unwrap(), || stop.load(Ordering::Acquire)).is_err()
        });
        waits.recv_timeout(Duration::from_secs(5)).unwrap();
        let active = Arc::new(AtomicUsize::new(0));
        let writers: Vec<_> = (0..4).map(|_| std::thread::spawn({
            let (request, active, told) = (request(&repo, "full-access"), active.clone(), told.clone());
            move || {
                let _lease = acquire(&request, || told.send(()).unwrap(), || false).unwrap();
                assert_eq!(active.fetch_add(1, Ordering::AcqRel), 0);
                std::thread::sleep(Duration::from_millis(10));
                active.fetch_sub(1, Ordering::AcqRel);
            }
        })).collect();
        for _ in 0..4 { waits.recv_timeout(Duration::from_secs(5)).unwrap(); }
        assert_eq!(active.load(Ordering::Acquire), 0);
        stop.store(true, Ordering::Release);
        assert!(cancelled.join().unwrap());
        drop(first);
        for writer in writers { writer.join().unwrap(); }
    }
}
