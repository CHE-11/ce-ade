fn main() {
    // Cargo's link-arg-tests only covers integration tests. The library
    // harness also needs Common Controls v6 before the Windows loader
    // resolves TaskDialogIndirect. Tauri supplies its own binary resource.
    #[cfg(target_env = "msvc")]
    {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
    }
    // Pinned Knowledge and Dumb taskbar buttons load their icon from the executable.
    // Keep these IDs in step with window_identity.rs, and above Tauri's 32512: Explorer
    // shows the lowest one as the app's own icon.
    let root = std::env::var("CARGO_MANIFEST_DIR").unwrap().replace('\\', "/");
    let mut windows = tauri_build::WindowsAttributes::new();
    for (id, name) in [(32601, "knowledge"), (32602, "dumb")] {
        let icon = format!("{root}/icons/{name}/icon.ico");
        println!("cargo:rerun-if-changed={icon}");
        windows = windows.append_rc_content(format!("{id} ICON \"{icon}\"\n"));
    }
    if let Err(error) = tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)) {
        println!("{error:#}");
        std::process::exit(1);
    }
}
