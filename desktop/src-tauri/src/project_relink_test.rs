//! Run with node desktop/frontend/tests/project-relink.mjs. Each stage gets a new Tauri process.
use super::*;
use std::sync::mpsc;

#[tauri::command]
fn relink_finished(
    error: String,
    timings: Option<std::collections::BTreeMap<String, u64>>,
    tx: tauri::State<'_, mpsc::Sender<String>>,
) {
    if let Some(times) = timings {
        eprintln!("Local pair timings (ms) {times:?}");
    }
    tx.send(error).unwrap();
}

#[test]
#[ignore = "requires the isolated project-relink runner"]
fn native_relink() {
    run_profile("uuid-relink-", 30);
}

#[test]
#[ignore = "requires node desktop/frontend/tests/storage-sync.mjs"]
fn native_storage() {
    run_profile("storage-profile-", 30);
}

#[test]
#[ignore = "requires node desktop/frontend/tests/dev-pair.mjs"]
fn native_dev_pair() {
    run_profile("dev-pair-ui-", 120);
}

// Exercise session creation through the real store and IPC without launching a provider.
#[tauri::command]
fn agent_session_new(project:String,agent:String,name:String)->Result<serde_json::Value,String>{
    if agent!="codex" || name=="first" || std::path::Path::new(&project)!=std::env::temp_dir().join("work"){
        return Err("Unexpected continuation owner".into());
    }
    Ok(serde_json::json!({"name":name,"cwd":project,"recordId":"new-fixture","closed":false}))
}

fn run_profile(prefix: &str, timeout: u64) {
    use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
    let profile = std::env::temp_dir();
    assert!(app_settings::default_settings_folder().starts_with(&profile));
    assert!(profile.file_name().unwrap().to_string_lossy().starts_with(prefix));
    let script = std::fs::read_to_string(profile.join("stage.js")).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().build.dev_url = None;
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            config: Some(profile.clone()),
            data: Some(profile.clone()),
            local_data: Some(profile.clone()),
            cache: Some(profile.clone()),
            log: Some(profile.clone()),
        }));
    let (tx, rx) = mpsc::channel::<String>();
    let (result, done) = mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(tx)
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            app_settings, patch_app_settings, workspace_state, save_workspace_state,
            save_app_settings, preview_app_settings, app_storage::migration_status, index_ignore, agent_session_new,
            app_storage::transcript_settings, agent_transcripts::agent_transcripts,
            ai_chat_list, ai_chat_save, ai_chat_load, ai_chat_delete,
            markdown_drop_path, read_binary_file,
            discover_repos, list_worktrees, worktree_review,
            folders_present, project_identity::resolve_project_identity,
            project_identity::bind_project_identity,
            agent_plans::agent_plans_list, agent_plans::agent_plan_save, agent_plans::agent_plan_archive,
            agent_plans::agent_plans_clear_archive, agent_plans::agent_plan_source,
            transfer::transfer_scan, transfer::transfer_digest, transfer::transfer_read, transfer::transfer_free_name,
            transfer::transfer_folder, transfer::transfer_write, transfer::transfer_finish, transfer::transfer_discard,
            relink_finished
        ])
        .setup(move |app| {
            assert_eq!(app.path().app_data_dir().unwrap(), profile);
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .visible(false)
                .data_directory(profile.join("webview"))
                .on_web_resource_request(|_, response| {
                    *response = tauri::http::Response::builder()
                        .header("Content-Type", "text/html")
                        .body(std::borrow::Cow::Owned(b"<!doctype html><body></body>".to_vec()))
                        .unwrap();
                })
                .on_page_load(move |window, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                        window.eval(&script).unwrap();
                    }
                })
                .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                result.send(rx.recv_timeout(std::time::Duration::from_secs(timeout))).unwrap();
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    app.run_return(|_, _| {});
    let error = done.recv().unwrap().unwrap();
    assert!(error.is_empty(), "{error}");
}
