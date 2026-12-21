The frontend build generates diagnostics.mjs here from scripts/paseo-diagnostics.mjs and the pinned public Paseo client. It also writes THIRD-PARTY-NOTICES.txt from the bundled packages' license and notice files. The Tauri resource directory includes both generated files.

Debug builds use the source entry point. Keep credentials, diagnostic homes and test fixtures out of this directory.
