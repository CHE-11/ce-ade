fn main() {
    #[cfg(target_os = "macos")]
    {
        let source = "src/connect/wire/enclave.m";
        println!("cargo:rerun-if-changed={source}");
        cc::Build::new().file(source).flag("-fobjc-arc").compile("connect_enclave");
        println!("cargo:rustc-link-lib=framework=Security");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    // Cargo's link-arg-tests only covers integration tests. The library
    // harness also needs Common Controls v6 before the Windows loader
    // resolves TaskDialogIndirect. Tauri supplies its own binary resource.
    #[cfg(target_env = "msvc")]
    {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
    }
    if let Err(error) = tauri_build::try_build(tauri_build::Attributes::new()) {
        println!("{error:#}");
        std::process::exit(1);
    }
}
