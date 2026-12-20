# Rust build storage in ce-ade

On December 19, 2026, the Windows checkout at `84f1d2c` contained the following
logical file sizes. Each row counts file lengths recursively under that path.
Hard links can count the same data several times, particularly in incremental
compilation sessions. Use the volume's free-space change during an isolated
cleanup to measure actual recovery.

| Path | GiB |
| --- | ---: |
| `src-tauri/target/debug/incremental` | 168.17 |
| `src-tauri/target/debug/deps` | 106.33 |
| `src-tauri/target/debug/build` | 17.25 |
| `src-tauri/target/release` | 14.20 |
| Root and frontend `node_modules` combined | 0.92 |

The first hidden desktop build with the new settings took 7m 47s. These
files in `src-tauri/target/debug` were compared with the existing outputs.

| File | Before (MiB) | After (MiB) |
| --- | ---: | ---: |
| `ce_ade_lib.lib` | 1792.0 | 507.3 |
| `libce_ade_lib.rlib` | 889.8 | 228.4 |
| `ce_ade.pdb` | 379.3 | 110.4 |

The three files were 72% smaller together. The earlier build's exact inputs
are unknown. This was one rebuild without a matched timing baseline.
During verification, the three debug subdirectories above still totaled
about 292 GiB, up about 0.46 GiB. The initial incremental inventory included
127 directories for `ce_ade_lib` and 18 for `ce_git_lib`. The profile change
does not purge that history. Cargo Check initially ran out of disk space
while the desktop build was also running. Run them sequentially on tight disks.

## Development settings

The dev profile in `src-tauri/Cargo.toml` keeps line tables for ce-ade and
disables debug information for external dependencies. Cargo's default
incremental compilation remains enabled for local development. The test
profile inherits the dev settings. Release settings and launch paths are unchanged.

Expect a dependency rebuild on first use. Previous artifacts can coexist with
the new ones, so allow extra disk space. Debuggers may lack local variables
and source locations inside dependencies. For full symbols, temporarily remove
both dev profile sections added after `84f1d2c` and rebuild.

## Reclaiming space later

1. Check that all builds, tests, debug windows and other agents using this
   workspace have stopped. Check for overrides and shared paths with
   `cargo metadata --no-deps --format-version 1 --manifest-path src-tauri/Cargo.toml`.
2. Inspect the debug directory for anything worth keeping. This checkout
   contained both older `ce_git` and current `ce_ade` outputs. Preserve any
   required binaries and symbols before cleanup.
3. Preview with `cargo clean --dry-run --profile dev --manifest-path src-tauri/Cargo.toml`.
   Review the scope before approving any removal. The project's **Cargo Clean**
   task runs unrestricted `cargo clean` and can remove release installers too.
4. After an approved cleanup, record free space again after rebuilding.
   Compare the same features and toolchain, and time repeated edits separately
   from the first build. Moving caches off a synced path on the same volume
   alone will not recover space.
