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
    // Compile the unprivileged phone app separately from the desktop webview.
    println!("cargo:rerun-if-changed=../companion/src");
    println!("cargo:rerun-if-changed=../frontend/build-direct.mjs");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("direct");
    let result = std::process::Command::new("node")
        .arg("../frontend/build-direct.mjs")
        .arg(out)
        .status()
        .expect("Node is required to build Companion");
    assert!(result.success(), "Failed to build the direct Companion UI");
    tauri_build::build()
}
