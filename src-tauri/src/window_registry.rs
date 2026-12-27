use std::sync::atomic::{AtomicU64, Ordering};
use std::collections::HashMap;

static NEXT: AtomicU64 = AtomicU64::new(1);

fn valid_mode(mode: &str) -> bool {
    matches!(mode, "chat" | "agent" | "dashboard" | "knowledge" | "dumb")
}

pub(crate) fn is_workspace(label: &str) -> bool {
    let Some((mode, id)) = label.strip_prefix("workspace-").and_then(|s| s.split_once('-')) else {
        return false;
    };
    valid_mode(mode) && !id.starts_with(['0', '+']) && id.parse::<u64>().is_ok()
}

pub(crate) fn label(mode: &str) -> Result<String, String> {
    if !valid_mode(mode) {
        return Err("Unknown window mode".into());
    }
    Ok(format!("workspace-{mode}-{}", NEXT.fetch_add(1, Ordering::Relaxed)))
}

#[derive(Default)]
pub(crate) struct Writer {
    pub(crate) label: String,
    pub(crate) writes: usize,
    pub(crate) turn: Option<String>,
    pub(crate) attached: bool,
    pub(crate) dirty: bool,
}

impl Writer {
    pub(crate) fn busy(&self) -> bool { self.writes > 0 || self.turn.is_some() }
}

pub(crate) fn acquire<'a, K: Eq + std::hash::Hash>(map: &'a mut HashMap<K, Writer>, key: K, label: &str, takeover: bool) -> Result<&'a mut Writer, String> {
    let owner = map.entry(key).or_default();
    if owner.label != label && !owner.label.is_empty() {
        if !takeover { return Err("This conversation is open for writing in another window.".into()); }
        if owner.busy() || owner.dirty { return Err("Finish the active turn or save the draft in the other window first.".into()); }
    }
    owner.label = label.to_owned();
    Ok(owner)
}


pub(crate) fn release<K>(map: &mut HashMap<K, Writer>, label: &str) {
    map.retain(|_, owner| owner.label != label || owner.writes > 0);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier, Mutex};

    #[test]
    fn window_labels() {
        assert_ne!(label("chat").unwrap(), label("chat").unwrap());
        assert!(label("agent").unwrap().starts_with("workspace-agent-"));
        assert!(label("knowledge").unwrap().starts_with("workspace-knowledge-"));
        assert!(label("dumb").unwrap().starts_with("workspace-dumb-"));
        assert!(is_workspace(&label("dashboard").unwrap()));
        assert!(!is_workspace("workspace-dashboard-0"));
        assert!(label("main").is_err());
    }

    #[test]
    fn exclusive_acquisition_and_recovery() {
        let map = Arc::new(Mutex::new(HashMap::new()));
        let barrier = Arc::new(Barrier::new(2));
        let threads = ["a", "b"].map(|label| {
            let map = map.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                acquire(&mut map.lock().unwrap(), "shared", label, false).is_ok()
            })
        });
        let results = threads.map(|thread| thread.join().unwrap());
        assert_ne!(results[0], results[1]);
        let mut map = map.lock().unwrap();
        let owner = map["shared"].label.clone();
        acquire(&mut map, "different", "c", false).unwrap();
        release(&mut map, &owner);
        assert!(acquire(&mut map, "shared", "new", false).is_ok());
        assert_eq!(map["different"].label, "c");
    }

    #[test]
    fn takeover_waits_for_drafts_and_turns() {
        let mut map = HashMap::new();
        acquire(&mut map, 1, "a", false).unwrap().dirty = true;
        assert!(acquire(&mut map, 1, "b", true).is_err());
        let writer = map.get_mut(&1).unwrap();
        writer.dirty = false;
        writer.turn = Some("turn".into());
        assert!(acquire(&mut map, 1, "b", true).is_err());
        map.get_mut(&1).unwrap().turn = None;
        assert!(acquire(&mut map, 1, "b", true).is_ok());
        assert!(acquire(&mut map, 1, "a", false).is_err());
    }
}
