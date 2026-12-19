fn main() {
    // The lib test harness does not use the desktop binary's Tauri manifest.
    println!("cargo:rerun-if-env-changed=CE_ADE_TEST_MANIFEST");
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("CE_ADE_TEST_MANIFEST").as_deref() == Ok("1")
    {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        let file = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("test.manifest");
        std::fs::write(&file, r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency><dependentAssembly>
    <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" />
  </dependentAssembly></dependency>
</assembly>"#).unwrap();
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}",file.display());
    }
    if std::env::var_os("CARGO_FEATURE_COMPANION").is_some() {
        println!("cargo:rerun-if-env-changed=CE_ADE_COMPANION_DIR");
        println!("cargo:rerun-if-changed=../scripts/companion-assets.mjs");
        let status = std::process::Command::new("node")
            .arg("../scripts/companion-assets.mjs")
            .arg(std::env::var_os("OUT_DIR").unwrap())
            .status().expect("Node is required to prepare companion assets");
        assert!(status.success(), "Failed to prepare the companion export");
    }
    tauri_build::build()
}
