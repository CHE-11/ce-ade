//! Share overlapping startup work only. Completed requests are never memoized,
//! so a subsequent settings or permission change always goes through setup.
use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, Mutex, OnceLock, Weak};

type Pending<T> = OnceLock<Result<T, String>>;
pub(crate) struct Startups<K, T> {
    active: Mutex<HashMap<K, Weak<Pending<T>>>>,
}

impl<K: Eq + Hash, T: Clone> Startups<K, T> {
    pub(crate) fn new() -> Self {
        Self {
            active: Mutex::new(HashMap::new()),
        }
    }

    fn acquire(&self, key: K) -> Arc<Pending<T>> {
        let mut entries = self.active.lock().unwrap_or_else(|e| e.into_inner());
        entries.retain(|_, v| v.strong_count() > 0);
        if let Some(pending) = entries.get(&key).and_then(Weak::upgrade)
            && pending.get().is_none()
        {
            return pending;
        }
        let pending = Arc::new(OnceLock::new());
        entries.insert(key, Arc::downgrade(&pending));
        pending
    }

    pub(crate) fn run(
        &self,
        key: K,
        start: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let pending = self.acquire(key);
        pending.get_or_init(start).clone()
    }
}

// Providers must positively identify a missing session before retrying a turn.
// Failed transports, cancellations, approvals and lost acknowledgements are terminal.
pub(crate) trait Provider {
    type Output;
    fn submit(&self, record: Option<&str>) -> Result<Self::Output, String>;
    fn missing(&self, result: &Self::Output) -> bool;
    fn start(&self) -> Result<String, String>;
    fn resume(&self) -> Result<(), String>;

    fn dispatch(&self, record: &mut Option<String>) -> Result<Self::Output, String> {
        let result = self.submit(record.as_deref())?;
        if !self.missing(&result) {
            return Ok(result);
        }
        *record = Some(self.start()?);
        self.resume()?;
        self.submit(record.as_deref())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::sync::Barrier;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn simultaneous_startups_share_only_the_same_scope_and_expire() {
        let manager = Startups::<(&str, &str), usize>::new();
        let barrier = Barrier::new(8);
        let starts = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for i in 0..8 {
                let manager = &manager;
                let starts = &starts;
                let barrier = &barrier;
                scope.spawn(move || {
                    let key = (if i < 4 { "a" } else { "b" }, "same-name");
                    let pending = manager.acquire(key);
                    barrier.wait();
                    let result = pending.get_or_init(|| Ok(starts.fetch_add(1, Ordering::Relaxed)));
                    assert!(result.is_ok());
                });
            }
        });
        assert_eq!(starts.load(Ordering::Relaxed), 2);
        assert!(
            manager
                .run(("a", "same-name"), || Err("offline".into()))
                .is_err()
        );
        assert_eq!(manager.run(("a", "same-name"), || Ok(7)), Ok(7));
    }

    struct Probe {
        first: Result<u8, String>,
        calls: Cell<usize>,
    }
    impl Provider for Probe {
        type Output = u8;
        fn submit(&self, record: Option<&str>) -> Result<u8, String> {
            self.calls.set(self.calls.get() + 1);
            if self.calls.get() == 1 {
                self.first.clone()
            } else {
                assert_eq!(record, Some("new"));
                Ok(4)
            }
        }
        fn start(&self) -> Result<String, String> {
            Ok("new".into())
        }
        fn resume(&self) -> Result<(), String> {
            Ok(())
        }
        fn missing(&self, status: &u8) -> bool {
            *status == 4
        }
    }
    #[test]
    fn only_confirmed_missing_sessions_can_retry_once() {
        for first in [Err("disconnect".to_string()), Ok(0), Ok(1), Ok(4)] {
            let retry = first == Ok(4);
            let probe = Probe {
                first: first.clone(),
                calls: Cell::new(0),
            };
            let mut record = Some("old".into());
            assert_eq!(probe.dispatch(&mut record), first);
            assert_eq!(probe.calls.get(), if retry { 2 } else { 1 });
            assert_eq!(record.as_deref(), Some(if retry { "new" } else { "old" }));
        }
    }
}
