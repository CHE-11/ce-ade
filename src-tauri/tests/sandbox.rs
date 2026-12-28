//! The benchmark uses its own parent job, never the production Code Mode job.
#[cfg(windows)]
#[path = "support/windows_probe.rs"]
mod executor;
#[cfg(windows)]
mod windows_worker {
    #[test]
    #[ignore = "explicit benchmark"]
    fn measure_windows() { super::executor::measure(); }
}
