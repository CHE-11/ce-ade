//! Host-owned PTYs. Clients see bounded text snapshots, never terminal escape actions.
//! The authenticated device ID arrives separately from the untrusted request.
use super::*;
use portable_pty::{MasterPty, PtySize, native_pty_system};
use sha2::{Digest, Sha256};

const DENY: &str = "Execution access denied by the host.";
const GONE: &str = "This host run ended or is unavailable.";

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Grant {
    pub terminal: bool,
    pub tasks: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Action {
    Take,
    Input { text: String },
    Resize { rows: u16, cols: u16 },
    Interrupt,
    Stop,
}

struct Run {
    workspace: Uuid,
    id: Uuid,
    owner: String,
    task: Option<String>,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    output: Arc<Mutex<String>>,
    exit: Option<u32>,
}

impl Run {
    fn write(&self, bytes: &[u8]) -> Result<(), String> {
        self.writer.lock().map_err(|_| GONE)?.write_all(bytes).map_err(|_| GONE.into())
    }

    fn poll(&mut self) {
        if self.exit.is_none() {
            self.exit = self.child.try_wait().ok().flatten().map(|s| s.exit_code());
        }
    }
    fn stop(&mut self) {
        self.poll();
        if self.exit.is_none() {
            if let Some(pid) = self.child.process_id() { crate::terminal::kill_tree(pid); }
            let _ = self.child.kill();
        }
    }
}
impl Drop for Run {
    fn drop(&mut self) { self.stop(); }
}

pub(super) struct Pool {
    pub grant: Grant,
    runs: Mutex<Vec<Run>>,
}

fn size(rows: u16, cols: u16) -> PtySize {
    PtySize { rows: rows.clamp(5, 120), cols: cols.clamp(20, 300), pixel_width: 0, pixel_height: 0 }
}

impl Pool {
    pub fn require_idle(&self, workspace: Uuid) -> Result<(), String> {
        let mut runs = self.runs.lock().map_err(|_| GONE)?;
        for run in runs.iter_mut().filter(|r| r.workspace == workspace) {
            run.poll();
            if run.exit.is_none() { return Err("Stop active tasks and terminals in this workspace first.".into()); }
        }
        Ok(())
    }

    pub fn new(grant: Grant) -> Self { Self { grant, runs: Mutex::default() } }

    fn root(&self, share: &Share, workspace: Uuid, device: &str) -> Result<String, String> {
        if device.is_empty() || (!self.grant.terminal && self.grant.tasks.is_empty()) {
            return Err(DENY.into());
        }
        let index = share.spaces.lock().map_err(|_| DENY)?.iter()
            .position(|s| s.identity.id == workspace).ok_or(DENY)?;
        share.root(index)
    }

    fn tasks(&self, root: &str) -> Vec<(String, String, String)> {
        if self.grant.tasks.is_empty() { return vec![]; }
        let path = Path::new(root);
        let folder = path.join(".ce-ade");
        if !crate::remote_computers::files::plain(&folder).is_ok_and(|m| m.is_dir()) { return vec![]; }
        let Some(file) = ["tasks.yml", "tasks.yaml"].iter().map(|name| folder.join(name))
            .find(|f| crate::remote_computers::files::plain(f).is_ok_and(|m| m.is_file() && m.len() < 512 * 1024))
            else { return vec![] };
        let Ok(source) = fs::read_to_string(file) else { return vec![] };
        let Ok(parsed) = crate::project_ade::parse_tasks(&source, path) else { return vec![] };
        parsed.tasks.into_iter().filter(|task| self.grant.tasks.contains(&task.name) && !task.command.is_empty()
            && task.depends_on.is_empty() && task.env.is_empty() && canonical(Path::new(&task.cwd)) == canonical(path))
            .map(|t| {
                let revision = format!("{:x}", Sha256::digest(t.command.as_bytes()));
                (t.name, t.command, revision)
            }).collect()
    }

    pub fn list(&self, share: &Share, workspace: Uuid, device: &str, access: access::Access<'_>) -> Result<Value, String> {
        let root = self.root(share, workspace, device)?;
        let tasks: Vec<_> = self.tasks(&root).into_iter().filter(|_| access.run(true)).map(|(name, command, revision)|
            json!({"name":name,"command":command,"revision":revision})).collect();
        let mut pool = self.runs.lock().map_err(|_| GONE)?;
        let mut runs = Vec::new();
        for run in pool.iter_mut().filter(|r| r.workspace == workspace && access.run(r.task.is_some())) {
            run.poll();
            let text = run.output.lock().map_err(|_| GONE)?;
            runs.push(json!({"id":run.id,"task":run.task,"mine":run.owner==device,"exit":run.exit,"text":text.as_str()}));
        }
        Ok(json!({"tasks":tasks,"runs":runs}))
    }

    pub fn launch(&self, share: &Share, workspace: Uuid, device: &str, task: Option<String>, revision: Option<String>) -> Result<Value, String> {
        let root = self.root(share, workspace, device)?;
        let command = match &task {
            Some(name) => Some(self.tasks(&root).into_iter()
                .find(|(task, _, hash)| task == name && Some(hash) == revision.as_ref())
                .ok_or("Host task unavailable or changed. Review its command again.")?.1),
            None if self.grant.terminal => None,
            None => return Err(DENY.into()),
        };
        let mut runs = self.runs.lock().map_err(|_| GONE)?;
        for run in &mut *runs { run.poll(); }
        if task.is_some() && runs.iter().any(|r| r.workspace == workspace && r.task == task && r.exit.is_none()) {
            return Err("This task is already running.".into());
        }
        if runs.len() >= 12 {
            let index = runs.iter().position(|r| r.exit.is_some()).ok_or("Stop a host run first.")?;
            runs.remove(index);
        }
        let builder = crate::terminal::shell_command(Path::new(&root), &crate::terminal::default_shell(), &[], command.as_deref())?;
        let pair = native_pty_system().openpty(size(30, 100)).map_err(|e| e.to_string())?;
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|e| e.to_string())?));
        let input = Arc::downgrade(&writer);
        let child = pair.slave.spawn_command(builder).map_err(|e| e.to_string())?;
        let output = Arc::new(Mutex::new(String::new()));
        let id = Uuid::new_v4();
        runs.push(Run { workspace, id, owner: device.to_owned(), task, master: pair.master,
            writer, child, output: output.clone(), exit: None });
        std::thread::spawn(move || {
            let mut decoder = Transcript::default();
            let mut bytes = [0; 8192];
            let mut pending = 0;
            while let Ok(n) = reader.read(&mut bytes[pending..]) {
                if n == 0 { break; }
                let end = pending + n;
                pending = 0;
                let mut plain = String::new();
                let mut chunks = bytes[..end].utf8_chunks().peekable();
                while let Some(chunk) = chunks.next() {
                    for c in chunk.valid().chars() {
                        if decoder.push(c, &mut plain) && cfg!(windows) {
                            // portable-pty creates ConPTY with INHERIT_CURSOR. There is
                            // no xterm on this host to answer its startup query.
                            let Some(input) = input.upgrade() else { return };
                            let Ok(mut writer) = input.lock() else { return };
                            if writer.write_all(b"\x1b[1;1R").is_err() { return; }
                        }
                    }
                    if !chunk.invalid().is_empty() {
                        if chunks.peek().is_none() && std::str::from_utf8(chunk.invalid())
                            .is_err_and(|error| error.error_len().is_none()) {
                            pending = chunk.invalid().len();
                        } else {
                            decoder.push('\u{fffd}', &mut plain);
                        }
                    }
                }
                bytes.copy_within(end - pending..end, 0);
                let mut text = output.lock().unwrap_or_else(|e| e.into_inner());
                text.push_str(&plain);
                let trim = text.ceil_char_boundary(text.len().saturating_sub(24 * 1024));
                if trim > 0 { text.drain(..trim); }
            }
        });
        Ok(json!({"id":id}))
    }

    pub fn control(&self, share: &Share, workspace: Uuid, device: &str, id: Uuid, action: Action, access: access::Access<'_>) -> Result<Value, String> {
        self.root(share, workspace, device)?;
        let mut runs = self.runs.lock().map_err(|_| GONE)?;
        let run = runs.iter_mut().find(|r| r.id == id && r.workspace == workspace && access.run(r.task.is_some())).ok_or(GONE)?;
        run.poll();
        if run.exit.is_some() { return Err(GONE.into()); }
        match action {
            Action::Take => run.owner = device.into(),
            _ if run.owner != device => return Err("Take control on this device first.".into()),
            Action::Stop => run.stop(),
            Action::Interrupt => run.write(&[3])?,
            Action::Resize { rows, cols } => run.master.resize(size(rows, cols)).map_err(|_| GONE)?,
            Action::Input { text } if self.grant.terminal && run.task.is_none() && text.len() <= 4096 =>
                run.write(text.as_bytes())?,
            _ => return Err(DENY.into()),
        }
        Ok(json!({}))
    }
}

// Consume terminal controls across read boundaries without retaining untrusted
// strings (for example OSC clipboard data). Only answer the initial cursor query.
#[derive(Default)]
enum Transcript {
    #[default]
    Start,
    Text,
    Escape(bool),
    Cursor,
    Six,
    Csi,
    Payload(bool),
}

impl Transcript {
    fn push(&mut self, c: char, text: &mut String) -> bool {
        use Transcript::*;
        let reply = matches!(self, Six) && c == 'n';
        *self = match (&*self, c) {
            (Payload(_), '\x07' | '\u{9c}') | (Payload(true), '\\') => Text,
            (Payload(_), _) => Payload(c == '\x1b'),
            (Start, '\x1b') => Escape(true),
            (_, '\x1b') => Escape(false),
            (Escape(_), ']' | 'P' | '_' | '^' | 'X') | (_, '\u{90}' | '\u{98}' | '\u{9d}'..='\u{9f}') => Payload(false),
            (Escape(true), '[') => Cursor,
            (Escape(false), '[') | (_, '\u{9b}') => Csi,
            (Escape(_), _) => Text,
            (Cursor, '6') => Six,
            (Cursor | Six | Csi, '@'..='~') => Text,
            (Cursor | Six | Csi, _) => Csi,
            (_, _) => {
                if !c.is_control() || matches!(c, '\n' | '\t') { text.push(c); }
                Text
            }
        };
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headless_terminal_answers_only_startup_and_discards_controls() {
        let mut decoder = Transcript::default();
        let mut output = String::new();
        let mut replies = 0;
        for part in ["\x1b[6", "n\x1b[32mReady ✅\x1b[0m", "\x1b]52;c;private", "\x1b\\\n\x1b[6n"] {
            for c in part.chars() {
                replies += usize::from(decoder.push(c, &mut output));
            }
        }
        assert_eq!(replies, 1);
        assert_eq!(output, "Ready ✅\n");
    }
}
