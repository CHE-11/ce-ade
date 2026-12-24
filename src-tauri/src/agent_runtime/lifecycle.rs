//! Reusable runtime leases. The caller supplies a complete compatibility key.
//! An active runtime belongs exclusively to its lease. Only idle entries can
//! be reclaimed, and a failed operation never returns its process to the pool.
use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

struct Idle<R> {
    generation: u64,
    runtime: R,
    released: Instant,
}

struct State<K, R> {
    idle: HashMap<K, Idle<R>>,
    active: HashSet<K>,
    generation: u64,
    ttl: Duration,
    stopped: bool,
}

pub(crate) struct Pool<K, R> {
    state: Mutex<State<K, R>>,
    changed: Condvar,
    limit: usize,
}

pub(crate) struct Lease<'a, K: Eq + Hash, R> {
    pool: &'a Pool<K, R>,
    key: K,
    generation: u64,
    pub runtime: Option<R>,
    healthy: bool,
}

impl<K: Eq + Hash + Clone + Send + 'static, R: Send + 'static> Pool<K, R> {
    pub fn start(limit: usize) -> Result<Arc<Self>, String> {
        let pool = Arc::new(Self {
            limit,
            changed: Condvar::new(),
            state: Mutex::new(State {
                idle: HashMap::new(),
                active: HashSet::new(),
                ttl: Duration::ZERO,
                generation: 0,
                stopped: false,
            }),
        });
        let timer = pool.clone();
        std::thread::Builder::new()
            .name("provider-idle".into())
            .spawn(move || {
                let mut state = timer.state.lock().unwrap_or_else(|e| e.into_inner());
                while !state.stopped {
                    let Some((key, entry)) = state.idle.iter().min_by_key(|(_, r)| r.released)
                    else {
                        state = timer.changed.wait(state).unwrap_or_else(|e| e.into_inner());
                        continue;
                    };
                    let remaining = state.ttl.saturating_sub(entry.released.elapsed());
                    if remaining.is_zero() || entry.generation != state.generation {
                        let key = key.clone();
                        let expired = state.idle.remove(&key);
                        drop(state);
                        drop(expired);
                        state = timer.state.lock().unwrap_or_else(|e| e.into_inner());
                    } else {
                        state = timer
                            .changed
                            .wait_timeout(state, remaining)
                            .unwrap_or_else(|e| e.into_inner())
                            .0;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(pool)
    }

    pub fn configure(&self, ttl: Duration) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.ttl == ttl || state.stopped {
            return;
        }
        state.ttl = ttl;
        state.generation += 1;
        // Let the timer drop processes outside the settings caller's lock.
        self.changed.notify_all();
    }

    pub fn acquire(&self, key: K) -> Result<Lease<'_, K, R>, String> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.stopped {
            return Err("Provider is shutting down.".into());
        }
        if state.active.len() >= self.limit || state.active.contains(&key) {
            return Err("Provider is busy. Try again after the current request.".into());
        }
        let cached = state.idle.remove(&key);
        let mut evicted = None;
        if state.idle.len() + state.active.len() >= self.limit {
            if let Some((oldest, _)) = state.idle.iter().min_by_key(|(_, r)| r.released) {
                let oldest = oldest.clone();
                evicted = state.idle.remove(&oldest);
            }
        }
        state.active.insert(key.clone());
        let generation = state.generation;
        let ttl = state.ttl;
        drop(state);
        drop(evicted);
        let runtime = cached
            .filter(|entry| entry.generation == generation && entry.released.elapsed() < ttl)
            .map(|entry| entry.runtime);
        Ok(Lease {
            pool: self,
            key,
            generation,
            runtime,
            healthy: false,
        })
    }

    pub fn shutdown(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.stopped = true;
        let idle = std::mem::take(&mut state.idle);
        self.changed.notify_all();
        drop(state);
        drop(idle);
    }
}

impl<K: Eq + Hash, R> Lease<'_, K, R> {
    pub fn release(mut self) {
        self.healthy = true;
    }
}

impl<K: Eq + Hash, R> Drop for Lease<'_, K, R> {
    fn drop(&mut self) {
        let mut state = self.pool.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(key) = state.active.take(&self.key)
            && self.healthy
            && !state.stopped
            && state.generation == self.generation
            && !state.ttl.is_zero()
            && let Some(runtime) = self.runtime.take()
        {
            state.idle.insert(
                key,
                Idle {
                    runtime,
                    released: Instant::now(),
                    generation: self.generation,
                },
            );
        }
        self.pool.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_project_switches_bound_active_and_cached_runtimes() {
        let pool = Pool::start(2).unwrap();
        pool.configure(Duration::from_secs(120));
        let marker = Arc::new(());
        let mut pinned = pool.acquire(0).unwrap();
        pinned.runtime = Some(marker.clone());
        for n in 1..=10000 {
            let mut next = pool.acquire(n).unwrap();
            next.runtime = Some(marker.clone());
            assert!(pool.acquire(n + 1).is_err());
            assert_eq!(Arc::strong_count(&marker), 3);
            next.release();
        }
        pool.shutdown();
        assert_eq!(Arc::strong_count(&marker), 2);
        pinned.release();
        assert_eq!(Arc::strong_count(&marker), 1);
    }

    #[test]
    fn compatibility_eviction_and_failure() {
        let pool = Pool::start(2).unwrap();
        pool.configure(Duration::from_secs(120));
        let mut a = pool.acquire(("a", 1)).unwrap();
        a.runtime = Some(1);
        assert!(pool.acquire(("a", 1)).is_err());
        let mut b = pool.acquire(("b", 1)).unwrap();
        assert!(pool.acquire(("a", 2)).is_err());
        b.runtime = Some(2);
        b.release();
        let other = pool.acquire(("a", 2)).unwrap();
        assert!(other.runtime.is_none());
        drop(other);
        a.release();
        assert!(pool.acquire(("b", 1)).unwrap().runtime.is_none());
        let a = pool.acquire(("a", 1)).unwrap();
        assert_eq!(a.runtime, Some(1));
        drop(a);
        assert!(pool.acquire(("a", 1)).unwrap().runtime.is_none());
        pool.shutdown();
        assert!(pool.acquire(("a", 1)).is_err());
    }

    #[test]
    fn changing_retention_revokes_idle_and_in_flight_leases() {
        let pool = Pool::start(2).unwrap();
        pool.configure(Duration::from_secs(120));
        let mut first = pool.acquire("one").unwrap();
        first.runtime = Some(1);
        first.release();
        let mut second = pool.acquire("two").unwrap();
        second.runtime = Some(2);
        pool.configure(Duration::ZERO);
        pool.configure(Duration::from_secs(120));
        second.release();
        assert!(pool.acquire("one").unwrap().runtime.is_none());
        assert!(pool.acquire("two").unwrap().runtime.is_none());
        pool.shutdown();
    }

    #[test]
    fn timer_releases_idle_process_and_shutdown_prevents_reuse() {
        let pool = Pool::start(1).unwrap();
        pool.configure(Duration::from_millis(10));
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let mut active = pool.acquire("scope").unwrap();
        active.runtime = Some(tx);
        std::thread::sleep(Duration::from_millis(25));
        assert_eq!(rx.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty));
        active.release();
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
        );
        let mut next = pool.acquire("scope").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        next.runtime = Some(tx);
        pool.shutdown();
        next.release();
        assert!(rx.recv().is_err());
    }
}
