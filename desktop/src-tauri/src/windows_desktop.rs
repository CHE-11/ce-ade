//! Real WebView2 windows with disposable state and no provider connections.
use super::*;
use std::{path::Path, sync::mpsc, time::{Duration, Instant}};
use tauri::{Listener, WebviewUrl, utils::config::{AppDirectoriesOverride, AppDirectoryOverrides}};

fn until(description: &str, mut check: impl FnMut() -> bool) {
    let start = Instant::now();
    while !check() {
        assert!(start.elapsed() < Duration::from_secs(15), "Timed out: {description}");
        std::thread::sleep(Duration::from_millis(80));
    }
}

fn exercise(app: &AppHandle, profile: &Path, restart: bool) {
    let window = |label: &str| {
        until(label, || app.get_webview_window(label).is_some());
        app.get_webview_window(label).unwrap()
    };
    let call = |view: &WebviewWindow, action: &str| {
        let (tx, rx) = mpsc::channel();
        let reply = format!("response-{}", uuid::Uuid::new_v4());
        app.once(reply.clone(), move |event| { let _ = tx.send(event.payload().to_owned()); });
        view.eval(format!("window.checkFixture?.('{action}', '{reply}')")).unwrap();
        let value = rx.recv_timeout(Duration::from_secs(6)).unwrap_or_else(|_| panic!("{} {action} timed out", view.label()));
        let data: String = serde_json::from_str(&value).unwrap();
        assert!(!data.starts_with("error:"), "{action}: {data}");
        data
    };
    let ready = |label: &str| {
        let view = window(label);
        until("React fixture ready", || {
            let (tx, rx) = mpsc::channel();
            let id = app.once("fixture-ready", move |_| { let _ = tx.send(()); });
            view.eval("if (window.checkFixture) window.checkFixture('ready', 'fixture-ready')").unwrap();
            let ok = rx.recv_timeout(Duration::from_millis(300)).is_ok();
            app.unlisten(id);
            ok
        });
        view
    };
    let main = ready("main");
    if restart {
        assert_eq!(call(&main, "read"), "primary");
        eprintln!("Restart restored primary state");
        return;
    }
    assert_eq!(call(&main, "save"), "primary");
    // A passive Connect poll in this empty profile must work with or without a browser child.
    assert_eq!(call(&main, "connect"), "null");
    let child = app.get_window("main").unwrap().add_child(
        tauri::webview::WebviewBuilder::new("fixture-child", WebviewUrl::External("about:blank".parse().unwrap())),
        tauri::LogicalPosition::new(0., 0.),
        tauri::LogicalSize::new(10., 10.),
    ).unwrap();
    assert_eq!(call(&main, "connect"), "null");
    call(&main, "shared");
    until("first writer", || call(&main, "status") == "writer");
    assert_eq!(call(&main, "busy"), "false");
    child.close().unwrap();
    eprintln!("Connect, conversation access and activity with child webview passed");
    call(&main, "toggle");
    call(&main, "shortcut");
    let second = ready("workspace-chat-1");
    assert_eq!(call(&second, "connect"), "Open Connect in the main window.");
    assert_eq!(call(&second, "mode"), "CHAT MODE");
    assert_eq!(call(&second, "read"), "fresh");
    call(&second, "save");
    call(&second, "new");
    let third = ready("workspace-chat-2");
    assert_eq!(call(&third, "mode"), "CHAT MODE");
    assert_eq!(app.webview_windows().len(), 3);
    call(&third, "toggle");
    assert_eq!(call(&third, "mode"), "AGENT MODE");
    assert_eq!(call(&main, "mode"), "CHAT MODE");
    assert_eq!(call(&second, "mode"), "CHAT MODE");
    eprintln!("Shortcut, Chat + Chat, Chat + Agent and three windows passed");


    for view in [&main, &second] { call(view, "load-file"); }
    assert_eq!(call(&main, "write-file"), "saved");
    assert_eq!(call(&second, "write-file"), "conflict");
    assert_eq!(std::fs::read_to_string(profile.join("shared.txt")).unwrap(), "main");

    call(&second, "shared");
    call(&third, "independent");
    until("second writer", || call(&third, "status") == "writer");
    let key = Some("fixture".to_string());
    let active = chat(&app.get_webview(main.label()).unwrap(), &key, "shared").unwrap();
    let independent = chat(&app.get_webview(third.label()).unwrap(), &key, "independent").unwrap();
    assert!(chat(&app.get_webview(second.label()).unwrap(), &key, "shared").is_err());
    assert_eq!(call(&main, "busy"), "true");
    assert_eq!(call(&second, "busy"), "false");
    call(&main, "publish");
    until("live update", || call(&second, "value") == "from-main");
    call(&second, "take");
    until("busy takeover blocked", || call(&second, "status") == "blocked");
    drop(active);
    call(&second, "take");
    until("idle takeover", || call(&second, "status") == "writer" && call(&main, "status") == "reader");
    assert!(chat(&app.get_webview(main.label()).unwrap(), &key, "shared").is_err());
    assert!(chat(&app.get_webview(second.label()).unwrap(), &key, "shared").is_ok());
    call(&second, "publish");
    until("reverse update", || call(&main, "value") == "from-workspace-chat-1");
    drop(independent);
    eprintln!("Conflict, independent work, live updates and takeover passed");

    main.eval("document.getElementById('top-bar-close').click()").unwrap();
    until("close main", || app.get_webview_window("main").is_none());
    assert_eq!(app.webview_windows().len(), 2);
    assert!(target(app).is_some());
    call(&third, "new");
    let fourth = ready("workspace-agent-3");
    assert_eq!(call(&fourth, "mode"), "AGENT MODE");
    eprintln!("Surviving window created another Agent window");

    let size = fourth.inner_size().unwrap();
    fourth.set_size(tauri::PhysicalSize::new(size.width + 60, size.height + 60)).unwrap();
    until("resize", || fourth.inner_size().unwrap().width != size.width);
    call(&fourth, "maximize");
    until("maximize", || fourth.is_maximized().unwrap());
    call(&fourth, "maximize");
    until("restore", || !fourth.is_maximized().unwrap());
    // Minimized WebView2 surfaces may suspend script evaluation.
    call(&fourth, "minimize");
    until("minimize", || fourth.is_minimized().unwrap());
    fourth.unminimize().unwrap();
    until("unminimize", || !fourth.is_minimized().unwrap());
    eprintln!("Resize, maximize, restore and minimize passed");
}

#[test]
#[ignore = "node scripts/test-windows.mjs supplies the isolated profile and webview bundle"]
fn multi_window() {
    let profile = std::path::PathBuf::from(std::env::var_os("CE_ADE_WINDOW_TEST").unwrap());
    assert!(crate::app_settings::state_folder().starts_with(&profile));
    let bundle = std::fs::read(profile.join("fixture.js")).unwrap();
    let mut context = tauri::generate_context!();
    let config = context.config_mut();
    config.build.dev_url = None;
    config.app.windows[0].url = WebviewUrl::CustomProtocol("fixture://localhost/".parse().unwrap());
    config.app.windows[0].visible = false;
    config.app.windows[0].focus = false;
    config.app.app_directories_override = Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
        config: Some(profile.clone()), data: Some(profile.clone()),
        local_data: Some(profile.clone()), cache: Some(profile.clone()), log: Some(profile.clone()),
    }));
    let (tx, rx) = mpsc::channel();
    let app = tauri::Builder::default().any_thread()
        .invoke_handler(tauri::generate_handler![
            super::new_window, super::conversation_access, super::window_activity,
            crate::connect::desktop::connect,
            crate::workspace_state, crate::save_workspace_state, crate::read_text_file, crate::write_text_file
        ])
        .register_uri_scheme_protocol("fixture", move |_, request| {
            let (mime, body) = if request.uri().path() == "/fixture.js" {
                ("application/javascript", bundle.clone())
            } else {
                ("text/html", br#"<!doctype html><body><div id="root"></div><script src="/fixture.js"></script>"#.to_vec())
            };
            tauri::http::Response::builder().header("Content-Type", mime).body(body).unwrap()
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    exercise(&handle, &profile, std::env::var_os("CE_ADE_WINDOW_RESTART").is_some());
                }));
                let _ = tx.send(result);
                handle.exit(0);
            });
            Ok(())
        }).build(context).unwrap();
    app.run_return(|_, _| {});
    if let Err(error) = rx.recv().unwrap() { std::panic::resume_unwind(error); }
}
