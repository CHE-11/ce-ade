//! Explicit Windows-only smoke test. Never use the user's browser profile.
use super::*;
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpListener,
    time::Duration,
};
use tauri::{Listener, LogicalPosition, LogicalSize, WebviewUrl};

fn evaluate(view: &tauri::Webview, expression: &str) -> Result<Value, String> {
    let params = json!({"expression":expression,"returnByValue":true,"awaitPromise":true});
    let reply = browser::protocol(view, "Runtime.evaluate", params.to_string())?;
    let result: Value = serde_json::from_str(&reply).map_err(|e| e.to_string())?;
    if let Some(error) = result.get("exceptionDetails") {
        return Err(error["exception"]["description"].to_string());
    }
    Ok(result["result"]["value"].clone())
}

fn controls(host: &tauri::Webview) -> Result<(), String> {
    let path =
        std::env::var_os("CE_ADE_TEST_CONTROLS").ok_or("Run scripts/test-browser.mjs --smoke")?;
    let bundle = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    evaluate(host, &format!("{bundle}\nBrowserControls.previewHeader()"))?;
    for width in [960, 320] {
        use base64::Engine;
        host.set_size(LogicalSize::new(width, 500)).map_err(|e| e.to_string())?;
        std::thread::sleep(Duration::from_millis(250));
        let height = evaluate(host, "document.getElementById('device').offsetHeight")?;
        assert_eq!(evaluate(host, "document.getElementById('device').scrollWidth <= innerWidth")?, true);
        let shot = browser::protocol(host, "Page.captureScreenshot",
            json!({"format":"png","clip":{"x":0,"y":0,"width":width,"height":height,"scale":1}}).to_string())?;
        let image: Value = serde_json::from_str(&shot).unwrap();
        let bytes = base64::engine::general_purpose::STANDARD.decode(image["data"].as_str().unwrap()).unwrap();
        std::fs::write(format!("target/viewport-{width}.png"), bytes).map_err(|e| e.to_string())?;
    }
    host.set_size(LogicalSize::new(400, 500)).map_err(|e| e.to_string())?;
    evaluate(host, "BrowserControls.check()")?;
    for (id, dx, dy) in [
        ("divider", 40., 0.),
        ("handle-width", 10., 0.),
        ("handle-height", 0., 5.),
        ("handle-both", 10., 5.),
    ] {
        let bounds = evaluate(
            host,
            &format!("document.getElementById('{id}').getBoundingClientRect().toJSON()"),
        )?;
        let x = bounds["left"].as_f64().ok_or("Missing control")? + 10.;
        let y = bounds["top"].as_f64().ok_or("Missing control")? + 10.;
        for (kind, x, y, buttons) in [
            ("mousePressed", x, y, 1),
            ("mouseMoved", x + dx, y + dy, 1),
            ("mouseReleased", x + dx, y + dy, 0),
        ] {
            let params =
                json!({"type":kind,"x":x,"y":y,"button":"left","buttons":buttons,"clickCount":1});
            browser::protocol(host, "Input.dispatchMouseEvent", params.to_string())?;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let result = evaluate(host, "BrowserControls.finish()")?;
    eprintln!("Divider, width, height and reset: {result}");
    if result != json!(["67", "508", "429", true]) {
        return Err("Control drag or reset mismatch".into());
    }
    if evaluate(host, "BrowserControls.editor()")? != true {
        return Err("Editor component integration failed".into());
    }
    eprintln!(
        "BrowserTab settings, fallback, retry, overlay, move, agent handoff and close passed with fixture IPC"
    );
    Ok(())
}

// Only interact with the isolated harness's own native dialog. Never send
// keystrokes to the desktop or act on a window belonging to another process.
fn answer_camera_prompt(allow: bool) -> Result<(), String> {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn FindWindowExW(parent: isize, after: isize, class: *const u16, title: *const u16) -> isize;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
    }
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
    let class = wide("#32770");
    let title = wide("ce-ade Browser");
    // RFD's common-controls v6 TaskDialog uses custom OK and Cancel IDs.
    const TDM_CLICK_BUTTON: u32 = 0x0400 + 102;
    let button = if allow { 1000 } else { 1001 };
    for _ in 0..150 {
        std::thread::sleep(Duration::from_millis(30));
        let mut dialog = 0;
        unsafe {
            loop {
                dialog = FindWindowExW(0, dialog, class.as_ptr(), title.as_ptr());
                if dialog == 0 { break; }
                let mut pid = 0;
                GetWindowThreadProcessId(dialog, &mut pid);
                if pid != std::process::id() { continue; }
                eprintln!("Found native permission dialog, selecting button {button}");
                if PostMessageW(dialog, TDM_CLICK_BUTTON, button, 0) != 0 {
                    return Ok(());
                }
            }
        }
    }
    Err("Missing native camera permission dialog".into())
}

fn exercise(app: &AppHandle, root: PathBuf) -> Result<(), String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let url = url::Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    std::thread::spawn(move || {
        for mut socket in listener.incoming().flatten() {
            let _ = socket.set_read_timeout(Some(Duration::from_secs(1)));
            let _ = socket.read(&mut [0; 4096]);
            let _ = socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<!doctype html><meta name=viewport content='width=device-width,initial-scale=1,viewport-fit=cover'><title>Fixture</title><main>Fixture</main>");
        }
    });
    let profile = root.join(if cfg!(debug_assertions) {
        "browser-debug-dev"
    } else {
        "browser-debug"
    });
    let window = app.get_window("main").ok_or("Missing test host")?;
    let mut ids = Vec::new();
    for label in [
        "main",
        "browser-b0000000000000001",
        "browser-b0000000000000002",
    ] {
        let (tx, rx) = std::sync::mpsc::channel();
        let builder = WebviewBuilder::new(label, WebviewUrl::External(url.clone())).on_page_load(
            move |webview, event| {
                if event.event() == tauri::webview::PageLoadEvent::Finished {
                    refresh_preview(webview.clone());
                    let _ = tx.send(());
                }
            },
        );
        let builder = builder.initialization_script(browser::REMOTE_DEVTOOLS_SHORTCUT)
            .on_permission_request(|_, kind| browser::browser_permission(kind));
        let (builder, directory) = configure(app, builder.data_directory(root.join("ordinary")))?;
        let builder = if directory.is_some() {
            // Fake capture devices only. Keep the actual permission flow enabled.
            builder.additional_browser_args("--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --use-fake-device-for-media-stream")
        } else { builder };
        if label == "main" {
            assert!(directory.is_none());
        } else {
            assert_eq!(directory.as_ref(), Some(&profile));
            register(label.into(), directory);
        }
        eprintln!("Creating test webview {label}");
        let page = window
            .add_child(
                builder,
                LogicalPosition::new(0., 0.),
                LogicalSize::new(400., 500.),
            )
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(10))
            .map_err(|e| e.to_string())?;
        if label == "main" {
            evaluate(&page, "document.cookie = 'ordinary=fixture; path=/'")?;
            controls(&page)?;
            let fixture_view = |name: &str| {
                let builder = WebviewBuilder::new(name, WebviewUrl::External(url.clone()))
                    .data_directory(root.join("ordinary"));
                app.get_window(name).ok_or("Missing fixture window")?
                    .add_child(builder, LogicalPosition::new(0., 0.), LogicalSize::new(400., 500.))
                    .map_err(|e| e.to_string())
            };
            fixture_view("workspace-chat-1")?;
            let primary = fixture_view("settings-main")?;
            let secondary = fixture_view("settings-workspace-chat-1")?;
            use tauri_plugin_store::StoreExt;
            assert!(!app_settings::browser_debug_preference(app, None)?);
            app.store("settings.json").map_err(|e| e.to_string())?
                .set("unrelated", json!("preserved"));
            verify_preference(app, &primary, &root, true)?;
            verify_preference(app, &secondary, &root, false)?;
            verify_preference(app, &secondary, &root, true)?;
        } else {
            assert_eq!(
                evaluate(&page, "document.cookie.includes('ordinary=fixture')")?,
                false
            );
            assert!(
                tauri::async_runtime::block_on(browser_debug_preference(
                    app.clone(),
                    page.clone(),
                    false
                ))
                .is_err()
            );
            assert!(app_settings::browser_debug_preference(app, None)?);
            let saved: Value = serde_json::from_slice(
                &std::fs::read(root.join("settings.json")).unwrap(),
            ).unwrap();
            assert_eq!(saved["embeddedBrowserDebugging"], true);
        }
        let info = browser::protocol(&page, "Target.getTargetInfo", "{}".into())?;
        let parsed: Value = serde_json::from_str(&info).map_err(|e| e.to_string())?;
        ids.push(parsed["targetInfo"]["targetId"].clone());
    }
    let label = "browser-b0000000000000001";
    let page = app.get_webview(label).unwrap();
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_STATE_DENY,
    };
    let media_state = "navigator.permissions.query({name:'camera'}).then(permission => permission.state)";
    browser::set_media_permission(
        &page,
        &url.origin().ascii_serialization(),
        COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_STATE_DENY,
    )?;
    assert_eq!(evaluate(&page, media_state)?, "denied");
    browser::clear_data(&page, browser::ClearTarget::MediaPermissions, url.as_str())?;
    assert_eq!(evaluate(&page, media_state)?, "prompt");

    browser::media::install(&page);
    let capture = r#"navigator.mediaDevices.getUserMedia({video:true}).then(stream => {
        const name = stream.getVideoTracks()[0].label;
        stream.getTracks().forEach(track => track.stop());
        return name;
    }, error => error.name)"#;
    for allowed in [false, true] {
        let answer = std::thread::spawn(move || answer_camera_prompt(allowed));
        let result = evaluate(&page, capture);
        answer.join().unwrap()?;
        let result = result?;
        eprintln!("Simulated camera request: {result}");
        if allowed {
            assert!(result.as_str().unwrap_or_default().to_lowercase().contains("fake"));
        } else {
            assert_eq!(result, "NotAllowedError");
        }
    }

    browser::watch_in_document_navigation(&page);
    let (location_tx, location_rx) = std::sync::mpsc::channel();
    let listener = app.listen("browser-location", move |event| {
        let _ = location_tx.send(event.payload().to_owned());
    });
    evaluate(&page, "history.replaceState(null, '', '/signed-in')")?;
    let location = location_rx.recv_timeout(Duration::from_secs(5));
    app.unlisten(listener);
    let location: Value =
        serde_json::from_str(&location.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    assert_eq!(location, json!({"label":label,"url":url.join("signed-in").unwrap()}));
    evaluate(&page, "history.replaceState(null, '', '/')")?;
    let shortcut = evaluate(&page, r#"(() => {
        let reachedDocument = false;
        document.addEventListener('keydown', () => reachedDocument = true, {once:true});
        const allowed = document.body.dispatchEvent(new KeyboardEvent('keydown',
          {bubbles:true, cancelable:true, ctrlKey:true, shiftKey:true, code:'KeyI'}));
        return [allowed, reachedDocument];
    })()"#)?;
    assert_eq!(shortcut, json!([true,false]));
    evaluate(&page, "document.cookie='test=1';localStorage.test='1';sessionStorage.test='1'")?;
    let data = "[document.cookie.includes('test=1'),localStorage.test,sessionStorage.test]";
    assert!(browser::clear_data(&page, browser::ClearTarget::Site, "https://wrong.invalid").is_err());
    browser::clear_data(&page, browser::ClearTarget::Cache, url.as_str())?;
    assert_eq!(evaluate(&page, data)?, json!([true,"1","1"]));
    browser::clear_data(&page, browser::ClearTarget::Site, url.as_str())?;
    assert_eq!(evaluate(&page, data)?, json!([false,null,null]));
    let active = std::fs::read_to_string(profile.join("EBWebView/DevToolsActivePort"))
        .or_else(|_| std::fs::read_to_string(profile.join("DevToolsActivePort")))
        .map_err(|e| e.to_string())?;
    let endpoint = port(&active).ok_or("No debugging endpoint")?;
    let targets: Vec<Value> = tauri::async_runtime::block_on(async {
        reqwest::Client::builder()
            .no_proxy()
            .build()?
            .get(format!("http://127.0.0.1:{endpoint}/json/list"))
            .send()
            .await?
            .json()
            .await
    })
    .map_err(|e: reqwest::Error| e.to_string())?;
    let exposed = |id: &Value| targets.iter().any(|t| &t["id"] == id);
    if ids[1] == ids[2] || exposed(&ids[0]) || !exposed(&ids[1]) || !exposed(&ids[2]) {
        return Err("Unexpected debugging target isolation".into());
    }
    eprintln!("Two distinct targets, host excluded");
    let open = |key: &str| -> Result<String, String> {
        tauri::async_runtime::block_on(browser_devtools_open(app.clone(), key.into()))?;
        Ok(tabs()[key].inspector.clone().unwrap())
    };
    let first_id = open(label)?;
    let second_id = open("browser-b0000000000000002")?;
    assert_ne!(first_id, second_id);
    let inspector = app.get_webview(&first_id).unwrap();
    let other = app.get_webview(&second_id).unwrap();
    browser::place(&other, 1020., 0., 300., 500., true)?;
    for (view, id) in [(&inspector, &ids[1]), (&other, &ids[2])] {
        assert!(view.url().unwrap().as_str().ends_with(id.as_str().unwrap()));
    }
    eprintln!("Two live inspectors connected to distinct page targets");
    let source = page.window();
    let floating = tauri::window::WindowBuilder::new(app, "float-test")
        .visible(false).build().map_err(|e| e.to_string())?;
    evaluate(&page, r#"window.__transferMarker = 42;
        const input = document.createElement('input');
        input.id = 'transfer-input'; input.value = 'unsaved'; document.body.append(input);
        document.body.style.height = '3000px'; window.scrollTo(0, 120); true"#)?;
    assert!(transfer(app, label, &floating, &source).is_err());
    assert!(transfer(app, "unknown", &source, &floating).is_err());
    transfer(app, label, &source, &floating)?;
    assert_eq!(app.get_webview(label).unwrap().window().label(), "float-test");
    assert_eq!(app.get_webview(&first_id).unwrap().window().label(), "float-test");
    assert!(transfer(app, label, &source, &floating).is_err());
    assert_eq!(evaluate(&page, "window.__transferMarker")?, 42);
    transfer(app, label, &floating, &source)?;
    assert_eq!(evaluate(&page, "window.__transferMarker")?, 42);
    assert_eq!(evaluate(&page, "[document.getElementById('transfer-input').value, scrollY]")?, json!(["unsaved",120]));
    evaluate(&page, "document.getElementById('transfer-input').remove(); document.body.style.height=''; window.scrollTo(0,0); true")?;
    floating.destroy().map_err(|e| e.to_string())?;
    eprintln!("Live browser and inspector round trip passed");
    browser::place(&inspector, 410., 0., 600., 500., true)?;
    // Edge places its tab strips inside nested shadow roots.
    let read_panels = r#"(() => {
        const ids = [];
        function visit(root) {
            for (const el of root.querySelectorAll('*')) {
                if (el.id.startsWith('tab-')) ids.push(el.id);
                if (el.shadowRoot) visit(el.shadowRoot);
            }
        }
        visit(document);
        return ids;
    })()"#;
    let mut panels = Value::Null;
    for _ in 0..80 {
        panels = evaluate(&inspector, read_panels)?;
        if panels.to_string().contains("tab-elements") {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    eprintln!("Inspector panels {panels}");
    if !panels.to_string().contains("tab-elements") {
        eprintln!(
            "Inspector document {}",
            evaluate(
                &inspector,
                "[document.title, document.body.innerText.slice(0,250),document.body.childElementCount]"
            )?
        );
    }
    for id in ["tab-elements", "tab-console", "tab-network", "tab-sources"] {
        if !panels
            .as_array()
            .is_some_and(|items| items.iter().any(|v| v == id))
        {
            return Err(format!("Missing inspector panel {id}"));
        }
    }
    evaluate(&page, "window.fixtureId = 'first-tab'")?;
    let probe = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../frontend/tests/browser-inspector.js"),
    )
    .map_err(|e| e.to_string())?;
    let checked = evaluate(&inspector, &probe)?;
    eprintln!("Inspector checks {checked}");
    assert_eq!(checked, json!(["first-tab", true, true]));
    // Use the normal picker and screenshot functions on a known CSS target.
    evaluate(&page, include_str!("browser_page.js"))?;
    evaluate(
        &page,
        r#"document.body.innerHTML = '<button id="target" style="position:absolute;top:10px;left:10px;width:100px;height:100px">Pick me</button><textarea id="sample" style="position:absolute;top:160px">Selection check</textarea><div style="height:3000px"></div>'"#,
    )?;
    // Start the preview immediately, while the renderer may still be applying zoom.
    tauri::async_runtime::block_on(browser::browser_zoom(app.clone(), label.into(), 1.2))?;
    let mut revision = 0;
    let installed = std::cell::Cell::new(true);
    let inspector_zoom = std::cell::Cell::new(1.5);
    let other_width = evaluate(&other, "innerWidth")?;
    let mut layout = |w: u32, h: u32, scale: f64, visible: bool, fixed: bool| {
        revision += 1;
        let width = w as f64 * scale;
        let data = json!({
            "page":{"x":0,"y":0,"width":width,"height":h as f64 * scale},
            "inspector":{"x":width+8.,"y":0,"width":1200.-width,"height":500,"zoom":inspector_zoom.get()},
            "viewport":fixed.then(||json!({"width":w,"height":h,"scale":scale,"x":0,"y":0,
                "environment":(w == 393).then(||json!({"platform":"ios","style":"island",
                    "cutout":true,"homeBar":true,"installed":installed.get(),"keyboard":true,
                    "top":59*u32::from(installed.get()),"bottom":34*u32::from(installed.get()),"left":0,"right":0,"pixelRatio":3,"landscape":false,
                "topMax":59*u32::from(installed.get()),"bottomMax":34*u32::from(installed.get()),
                    "leftMax":59*u32::from(installed.get()),"rightMax":59*u32::from(installed.get())}))})),
            "revision":revision,"visible":visible,"zoom":1.2
        });
        tauri::async_runtime::block_on(browser_surface_layout(
            page.window(),
            app.clone(),
            label.into(),
            serde_json::from_value(data).unwrap(),
        ))
    };
    for (w, h, scale) in [
        (390, 844, 0.5),
        (390, 844, 0.35),
        (844, 390, 0.4),
        (1440, 900, 0.25),
        (320, 568, 0.75),
        (320, 568, 1.),
        (320, 568, 1.25),
        (320, 568, 1.5),
        (427, 643, 0.6),
    ] {
        layout(w, h, scale, true, true)?;
        std::thread::sleep(Duration::from_millis(200));
        let size = evaluate(
            &page,
            "[innerWidth,innerHeight,matchMedia('(max-width: 500px)').matches]",
        )?;
        eprintln!("Viewport {size}");
        if size != json!([w, h, w <= 500]) {
            return Err("Incorrect responsive layout".into());
        }
        if w == 390 && scale == 0.5 {
            for (factor, expected) in [(1.5, 670.), (1., 1005.)] {
                inspector_zoom.set(factor);
                layout(w, h, scale, true, true)?;
                for _ in 0..40 {
                    let width = evaluate(&inspector, "innerWidth")?.as_f64().ok_or("No inspector width")?;
                    if (width - expected).abs() <= 1. { break; }
                    std::thread::sleep(Duration::from_millis(50));
                }
                let width = evaluate(&inspector, "innerWidth")?.as_f64().unwrap();
                assert!((width - expected).abs() <= 1., "Inspector width {width} at {factor}");
                assert_eq!(evaluate(&other, "innerWidth")?, other_width);
                assert_eq!(evaluate(&page, "[innerWidth,innerHeight]")?, json!([w,h]));
            }
        }
        evaluate(&page, "ceAdeArmPick()")?;
        for (kind, buttons) in [("mousePressed", 1), ("mouseReleased", 0)] {
            let params =
                json!({"type":kind,"x":24,"y":24,"button":"left","buttons":buttons,"clickCount":1});
            browser::protocol(&page, "Input.dispatchMouseEvent", params.to_string())?;
        }
        let picked = evaluate(&page, "ceAdePickState()")?;
        if picked["selector"] != "#target" || picked["status"] != "selected" {
            return Err(format!("Wrong element at scale {scale}: {picked}"));
        }
        if !browser::capture_image(&page, "png", 100, false)?.starts_with("iVBORw0KGgo") {
            return Err(format!("Missing PNG at scale {scale}"));
        }
        let interaction = evaluate(
            &page,
            r#"(() => {
            const input = document.getElementById('sample');
            input.focus();
            input.setSelectionRange(0,9);
            window.scrollTo(0,120);
            const result = [input.value.slice(input.selectionStart,input.selectionEnd),Math.round(scrollY)];
            window.scrollTo(0,0);
            input.blur();
            return result;
        })()"#,
        )?;
        assert_eq!(interaction, json!(["Selection", 120]));
    }
    layout(427, 643, 0.6, false, true)?;
    layout(427, 643, 0.6, true, true)?;
    if evaluate(&page, "innerWidth")? != 427 {
        return Err("Lost preview after hide".into());
    }
    for path in ["next", "reload"] {
        if path == "next" {
            tauri::async_runtime::block_on(browser::browser_navigate(
                app.clone(),
                label.into(),
                url.join(path).unwrap().to_string(),
            ))?;
        } else {
            tauri::async_runtime::block_on(browser::browser_reload(app.clone(), label.into()))?;
        }
        for _ in 0..60 {
            std::thread::sleep(Duration::from_millis(100));
            if evaluate(
                &page,
                "location.pathname === '/next' && document.readyState === 'complete'",
            )
            .ok()
                == Some(json!(true))
            {
                break;
            }
        }
        let target: Value = serde_json::from_str(&browser::protocol(
            &page,
            "Target.getTargetInfo",
            "{}".into(),
        )?)
        .unwrap();
        if target["targetInfo"]["targetId"] != ids[1]
            || evaluate(&page, "[location.pathname,innerWidth,innerHeight]")?
                != json!(["/next", 427, 643])
        {
            return Err(format!("Target or viewport changed after {path}"));
        }
    }
    eprintln!("Target and custom viewport retained after hide, navigation and reload");
    // Toggle in place, without a coincidental change of size or viewport-fit.
    installed.set(false);
    layout(393, 852, 0.5, true, true)?;
    evaluate(&page, r#"window.savedQuery = matchMedia('(display-mode: standalone)');
        document.querySelector('meta[name=viewport]').content = 'width=device-width,initial-scale=1';
        savedQuery.addEventListener('change', event => {
            document.body.classList.toggle('app', event.matches && navigator.standalone === true);
        });
        document.head.insertAdjacentHTML('beforeend', `<style>
            body.app { padding-top: env(safe-area-inset-top, 0px) }
            @media (display-mode: standalone) and (max-width:600px) {
                body { padding-bottom: env(safe-area-inset-bottom, 0px) }
            }
        </style>`);
        window.addEventListener('resize', () => {
            const css = getComputedStyle(document.body);
            window.cachedPadding = [css.paddingTop, css.paddingBottom];
        });
        window.insertBeforePreview = CSSStyleSheet.prototype.insertRule;
        document.head.insertAdjacentHTML('beforeend','<style>@media (display-mode: browser){body{--ordinary:yes}}</style>'); true"#)?;
    evaluate(&page, "document.head.insertAdjacentHTML('beforeend','<style id=mode>@media (display-mode: standalone) { body { --mode: app } }</style>')")?;
    installed.set(true);
    layout(393, 852, 0.5, true, true)?;
    assert_eq!(evaluate(&page, "window.cachedPadding")?, json!(["59px","34px"]));
    assert_eq!(evaluate(&page, "getComputedStyle(document.body).getPropertyValue('--mode').trim()")?, "app");
    evaluate(&page, r#"(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('@media (display-mode: standalone) and (max-width:600px){body{--dynamic:yes}}');
        document.adoptedStyleSheets = [sheet];
        sheet.insertRule('@media (display-mode: fullscreen), (display-mode: standalone){body{--list:yes}}');
        sheet.insertRule('body{--keep:yes}');
        const root = document.querySelector('main').attachShadow({mode:'open'});
        root.innerHTML = '<style>@media (display-mode: standalone){:host{--shadow:yes}}</style>';
        return true;
    })()"#)?;
    let styles = r#"(() => {
        const css = getComputedStyle(document.body);
        return [savedQuery.matches, matchMedia('not all and (display-mode: browser)').matches,
            matchMedia('(display-mode: standalone) and (min-width:900px)').matches,
            ...['mode','ordinary','dynamic','list','keep'].map(k=>css.getPropertyValue('--'+k).trim()),
            getComputedStyle(document.querySelector('main')).getPropertyValue('--shadow').trim(),
            !!document.getElementById('ce-ade-clock'), CSSStyleSheet.prototype.insertRule === insertBeforePreview];
    })()"#;
    assert_eq!(evaluate(&page, styles)?, json!([true,true,false,"app","","yes","yes","yes","yes",true,false]));
    installed.set(false);
    layout(393, 852, 0.5, true, true)?;
    assert_eq!(evaluate(&page, "window.cachedPadding")?, json!(["0px","0px"]));
    assert_eq!(evaluate(&page, styles)?, json!([false,false,false,"","yes","","","yes","",false,true]));
    installed.set(true);
    layout(393, 852, 0.5, true, true)?;
    assert_eq!(evaluate(&page, "window.cachedPadding")?, json!(["59px","34px"]));
    eprintln!("Live Installed toggle updated cached header and footer padding (59/34 -> 0/0 -> 59/34)");
    for reload in [false, true] {
        if reload {
            tauri::async_runtime::block_on(browser::browser_reload(app.clone(), label.into()))?;
        }
        std::thread::sleep(Duration::from_millis(600));
        let observed = evaluate(&page, r#"(() => {
            const field = document.createElement('input');
            field.id = 'typing';
            field.style.paddingTop = 'env(safe-area-inset-top)';
            document.body.append(field);
            field.focus();
            for (const key of ['shift','a','b','back','space','c']) {
                document.getElementById('ce-ios-key-'+key)?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
            }
            return [screen.width, innerHeight, navigator.standalone, matchMedia('(display-mode: standalone)').matches,
                document.querySelectorAll('#ce-ade-cutout').length, !!document.getElementById('ce-ade-home'),
                field.value, getComputedStyle(field).paddingTop, visualViewport.height < innerHeight];
        })()"#)?;
        eprintln!("Mobile preview {observed}");
        // WebView2 rounds mobile CSS pixels through the host display scale.
        // Check the exact emulated screen and bound the CSS rounding separately.
        let scale = page.window().scale_factor().map_err(|e| e.to_string())?;
        let geometry = evaluate(&page, "[screen.width, innerWidth, visualViewport.width]")?;
        assert_eq!(geometry[0], 393);
        let visual = geometry[2].as_f64().ok_or("Missing visual viewport")?;
        let tolerance = if (393. * scale).fract() == 0. { 0.001 } else { 1. / scale + 0.001 };
        assert!((visual - 393.).abs() <= tolerance, "Unexpected viewport {geometry}");
        assert_eq!(geometry[1], visual.ceil() as u32);
        if observed != json!([393,852,true,true,1,true,"A c","59px",true]) {
            return Err(format!("Incorrect mobile preview {observed}"));
        }
    }
    tauri::async_runtime::block_on(browser_devtools_close(app.clone(), label.into()))?;
    layout(480, 600, 1., true, false)?;
    std::thread::sleep(Duration::from_millis(300));
    let zoomed = evaluate(&page, "[innerWidth,innerHeight]")?;
    eprintln!("Restored 120% zoom {zoomed}");
    assert_eq!(evaluate(&page, "!!(navigator.standalone || document.querySelector('#ce-ade-cutout,#ce-ade-home,#ce-ios-keyboard') || matchMedia('(display-mode: standalone)').matches)")?, false);
    if zoomed != json!([400, 500]) {
        return Err("Closing DevTools did not restore zoom".into());
    }
    tauri::async_runtime::block_on(browser::browser_zoom(app.clone(), label.into(), 1.))?;
    layout(480, 500, 1., true, false)?;
    std::thread::sleep(Duration::from_millis(300));
    let reset = evaluate(&page, "[innerWidth,innerHeight]")?;
    eprintln!("Reset viewport {reset}");
    if reset != json!([480, 500]) {
        return Err("Viewport not reset".into());
    }
    drop(inspector);
    drop(other);
    drop(page);
    let ordinary = app.get_webview("main").unwrap();
    let primary = app.get_webview("settings-main").ok_or("Missing Settings")?;
    verify_preference(app, &primary, &root, false)?;
    assert!(
        tauri::async_runtime::block_on(browser_devtools_capabilities(
            app.clone(),
            Some(label.into())
        ))?
        .reopen
    );
    assert!(open(label).is_err());
    assert_eq!(
        evaluate(&ordinary, "document.cookie.includes('ordinary=fixture')")?,
        true
    );
    let (_, directory) = configure(
        app,
        WebviewBuilder::new("disabled", WebviewUrl::External(url)),
    )?;
    assert!(directory.is_none());
    for id in [label, "browser-b0000000000000002"] {
        tauri::async_runtime::block_on(browser::browser_close(app.clone(), id.into()))?;
    }
    for _ in 0..80 {
        if app.get_webview(&first_id).is_none()
            && app.get_webview(&second_id).is_none()
            && app.get_webview(label).is_none()
            && !tabs().contains_key(label)
            && std::net::TcpStream::connect_timeout(
                &([127, 0, 0, 1], endpoint).into(),
                Duration::from_millis(100),
            )
            .is_err()
        {
            eprintln!("Page, inspector and loopback endpoint released");
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("Debugging resources remained after closing both tabs".into())
}

fn verify_preference(
    app: &AppHandle,
    host: &tauri::Webview,
    root: &std::path::Path,
    enabled: bool,
) -> Result<(), String> {
    use tauri_plugin_store::StoreExt;
    let store = app.store("settings.json").map_err(|e| e.to_string())?;
    tauri::async_runtime::block_on(browser_debug_preference(app.clone(), host.clone(), enabled))?;
    let saved: Value = serde_json::from_slice(
        &std::fs::read(root.join("settings.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    assert_eq!(saved["embeddedBrowserDebugging"], enabled);
    assert_eq!(saved["unrelated"], "preserved");
    store.reload().map_err(|e| e.to_string())?;
    assert_eq!(app_settings::browser_debug_preference(app, None)?, enabled);
    eprintln!("Production settings store saved and reloaded debugging={enabled}");
    Ok(())
}

#[test]
#[ignore = "opens isolated WebView2 debugging on loopback"]
fn native_inspector() {
    use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let root = std::env::temp_dir().join(format!("ce-ade-smoke-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            config: Some(root.clone()),
            data: Some(root.clone()),
            local_data: Some(root.clone()),
            cache: Some(root.clone()),
            log: Some(root.clone()),
        }));
    let profile = root.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .setup(move |app| {
            assert_eq!(app.path().app_data_dir().unwrap(), profile);
            assert_eq!(app.path().app_local_data_dir().unwrap(), profile);
            for name in ["main", "workspace-chat-1", "settings-main", "settings-workspace-chat-1"] {
                tauri::window::WindowBuilder::new(app, name)
                    .visible(false)
                    .build()?;
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    exercise(&handle, profile)
                }))
                .unwrap_or_else(|_| Err("Smoke test panicked".into()));
                let _ = tx.send(result);
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    app.run_return(|_, _| {});
    let _ = std::fs::remove_dir_all(root);
    rx.recv().unwrap().unwrap();
}
