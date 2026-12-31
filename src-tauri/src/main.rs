// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "daemon") {
        std::process::exit(ce_ade_lib::daemon_cli::run().unwrap_or_else(|error| {
            eprintln!("ce-ade daemon: {error}");
            1
        }));
    }
    if ce_ade_lib::headless() { return; }
    ce_ade_lib::run()
}
