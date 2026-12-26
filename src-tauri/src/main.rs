// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if ce_ade_lib::headless() { return; }
    ce_ade_lib::run()
}
