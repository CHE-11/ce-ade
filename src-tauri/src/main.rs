// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if ce_ade_lib::code_mode_headless() { return; }
    if ce_ade_lib::daemon_headless() { return; }
    if std::env::args().any(|arg| arg == ce_ade_lib::SWARM_READER_FLAG) {
        ce_ade_lib::serve_swarm_reader();
        return;
    }
    if std::env::args().any(|arg| arg == ce_ade_lib::PROJECT_READER_FLAG) {
        ce_ade_lib::serve_project_reader();
        return;
    }
    if std::env::args().any(|arg| arg == ce_ade_lib::TASKS_MCP_FLAG) {
        ce_ade_lib::serve_tasks_mcp();
        return;
    }
    if std::env::args().any(|arg| arg == ce_ade_lib::BROWSER_MCP_FLAG) {
        ce_ade_lib::serve_browser_mcp();
        return;
    }
    if std::env::args().any(|arg| arg == ce_ade_lib::COMPUTER_MCP_FLAG) {
        ce_ade_lib::serve_computer_mcp();
        return;
    }
    if std::env::args().any(|arg| arg == ce_ade_lib::QUESTION_MCP_FLAG) {
        ce_ade_lib::serve_question_mcp();
        return;
    }
    ce_ade_lib::run()
}
