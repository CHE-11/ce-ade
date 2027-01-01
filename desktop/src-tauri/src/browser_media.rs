//! WebView2's built-in permission flyout can be hidden in a child webview.
//! Keep the deferred request on the UI thread and ask in a native, owned dialog.
use std::{cell::RefCell, collections::HashMap, sync::atomic::{AtomicU64, Ordering}};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler, take_pwstr};
use windows_core::{Interface, PWSTR};

type Request = (ICoreWebView2PermissionRequestedEventArgs, ICoreWebView2Deferral);
thread_local! {
    static REQUESTS: RefCell<HashMap<u64, Request>> = RefCell::default();
}

fn ask(app: AppHandle, parent: &str, id: u64, origin: &str, device: &str) {
    let Some(window) = app.get_window(parent) else {
        return finish(id, false);
    };
    app.dialog()
        .message(format!("Allow {origin} to use your {device}?"))
        .title("ce-ade Browser")
        .parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom("Allow once".into(), "Block".into()))
        .show(move |allow| {
            let _ = app.run_on_main_thread(move || finish(id, allow));
        });
}

fn finish(id: u64, allow: bool) {
    let request = REQUESTS.with(|requests| requests.borrow_mut().remove(&id));
    if let Some((args, deferral)) = request {
        unsafe {
            if allow {
                let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
            }
            let _ = deferral.Complete();
        }
    }
}

pub fn install(page: &Webview) {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let app = page.app_handle().clone();
    let parent = page.window().label().to_owned();
    let result = page.with_webview(move |platform| unsafe {
        let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            let device = match kind {
                COREWEBVIEW2_PERMISSION_KIND_CAMERA => "camera",
                COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => "microphone",
                _ => return Ok(()),
            };
            // No persistent grant, including on dismissal. A previous profile
            // block can still be cleared with the site's Reset permissions action.
            let settings: ICoreWebView2PermissionRequestedEventArgs3 = args.cast()?;
            settings.SetSavesInProfile(false)?;
            settings.SetHandled(true)?;
            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let Ok(url) = url::Url::parse(&take_pwstr(uri)) else { return Ok(()) };
            if super::public_page_url(url.as_str()).is_err() {
                return Ok(());
            }
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let deferral = args.GetDeferral()?;
            REQUESTS.with(|requests| requests.borrow_mut().insert(id, (args, deferral)));
            ask(app.clone(), &parent, id, &url.origin().ascii_serialization(), device);
            Ok(())
        }));
        if let Err(error) = platform.controller().CoreWebView2()
            .and_then(|core| core.add_PermissionRequested(&handler, &mut Default::default()))
        {
            eprintln!("Could not register browser media requests: {error}");
        }
    });
    if let Err(error) = result {
        eprintln!("Could not access browser media permissions: {error}");
    }
}
