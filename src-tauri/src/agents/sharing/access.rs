//! The host supplies this policy alongside the request over private stdio.
//! Never deserialize it from a remote command or a portable project.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Policy {
    projects: Vec<Uuid>,
    workspaces: Vec<Uuid>,
    allow: Vec<String>,
}

// Older local bridges sent no per-device policy. Existing host grants still
// cap every operation, including when a legacy pairing is loaded.
#[derive(Clone, Copy)]
pub(super) struct Access<'a>(pub Option<&'a Policy>);

const DENY: &str = "Device access denied for this workspace or action.";

impl Access<'_> {
    pub fn allows(self, action: &str) -> bool {
        self.0.is_none_or(|p| p.allow.iter().any(|item| item == action))
    }

    pub fn visible(self, space: &Workspace) -> bool {
        !space.retired && self.0.is_none_or(|p| p.projects.contains(&space.identity.project)
            || p.workspaces.contains(&space.identity.id))
    }

    pub fn files(self, host: files::Access, managed: bool) -> files::Access {
        use files::Access::*;
        if host == None || !self.allows("read") { None }
        else if host == Write && self.allows(if managed { "write" } else { "main" }) { Write }
        else { Read }
    }

    pub fn run(self, task: bool) -> bool {
        self.allows(if task { "tasks" } else { "terminal" })
    }

    pub fn authorize(self, share: &Share, request: &mut Request) -> Result<(), String> {
        use Request::*;
        use integration::Action;
        let Some(policy) = self.0 else { return Ok(()) };
        let require = |ok: bool| if ok { Ok(()) } else { Err(DENY.to_string()) };
        match request {
            List { .. } => return Ok(()),
            Create { project, workspace, .. } => {
                require(self.allows("agents"))?;
                let spaces = share.spaces.lock().map_err(|_| DENY)?;
                let (index, space) = spaces.iter().enumerate().filter(|(_, s)| self.visible(s))
                    .nth(*project).ok_or("Workspace unavailable. Refresh the shared projects.")?;
                require(workspace.is_none_or(|id| id == space.identity.id))?;
                // A grant for Main alone must not create a new sibling checkout.
                if share.edit && !space.managed && space.git {
                    require(policy.projects.contains(&space.identity.project))?;
                }
                *project = index;
                *workspace = Some(space.identity.id);
                return Ok(());
            }
            Read { chat, .. } | Live { chat, .. } | Send { chat, .. } | Cancel { chat, .. }
            | Question { chat, .. } | Permission { chat, .. } => {
                require(self.allows("agents"))?;
                let row = share.chat(chat, None).ok_or(DENIED)?;
                let spaces = share.spaces.lock().map_err(|_| DENY)?;
                require(spaces.get(row.project).is_some_and(|s| self.visible(s)))?;
                return require(!matches!(request, Permission { .. }) || self.allows("approve"));
            }
            _ => {}
        }
        let spaces = share.spaces.lock().map_err(|_| DENY)?;
        let find = |id: &Uuid| spaces.iter().find(|s| s.identity.id == *id && self.visible(s)).ok_or(DENY);
        match request {
            Entries { workspace, .. } | OpenFile { workspace, .. } | RefreshFile { workspace, .. } | Changes { workspace }
            | Diff { workspace, .. } | Search { workspace, .. } | Inspect { workspace, .. } => {
                find(workspace)?;
                require(self.allows("read"))
            }
            Save { workspace, .. } | NewFile { workspace, .. } | MoveFile { workspace, .. }
            | RemoveFile { workspace, .. } => {
                require(self.files(share.files, find(workspace)?.managed) == files::Access::Write)
            }
            Review { workspace } | Integrate { workspace, .. } => {
                find(workspace)?;
                require(self.allows("read"))?;
                let permitted = match request {
                    Integrate { action: Action::Merge, .. } => self.allows("merge"),
                    Integrate { action: Action::Publish, .. } => self.allows("publish"),
                    Integrate { action: Action::Fetch | Action::Pull, .. } => self.allows("sync"),
                    Integrate { action: Action::Discard, .. } => self.allows("discard"),
                    Integrate { .. } => self.allows("commit"),
                    _ => ["commit", "merge", "publish", "sync", "discard"].iter().any(|key| self.allows(key)),
                };
                if permitted { Ok(()) } else { Err("This Git operation needs separate host authorization.".into()) }
            }
            Runs { workspace } | Control { workspace, .. } => {
                find(workspace)?;
                require(self.run(true) || self.run(false))
            }
            Launch { workspace, task, .. } => {
                find(workspace)?;
                require(self.run(task.is_some()))
            }
            _ => Err(DENY.into()),
        }
    }
}
