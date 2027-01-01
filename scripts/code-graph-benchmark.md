# Code graph benchmark

Run `pnpm bench:code-graph` from the project root with Node and ripgrep available. Run `node --test scripts/code-graph-benchmark.test.mjs` for measurement tests. The script emits JSON to stdout. The exported `tasks` array contains prompts, fixed literal searches and expected evidence. Use only the prompt when evaluating a model.

## Scripted baseline

Recorded before adding the storage module on Windows with Node 24.11.0, HEAD `17bb39f` and 696 source files under frontend/src, src-tauri/src and types. The normalized source SHA-256 was `cfb62cfa532d8e3f8be569de2e483439f8867220ddf3074e53951e2959af91d1`. Compare only identical source digests. Regenerate the control on a new revision before comparing retrieval strategies.

| Measurement for seven investigations | Fresh inventory median / p95 | Reused inventory median / p95 |
| --- | ---: | ---: |
| Inventory setup, ms | 25.13 / 28.34 | 0.003 / 0.003 |
| Suite elapsed excluding inventory, ms | 2892 / 3309 | 3039 / 6297 |
| Node process CPU including setup, ms | 2860 / 3110 | 2969 / 4250 |
| End-of-suite Node RSS, MiB | 133.1 / 147.9 | 219.4 / 226.1 |

Each of ten samples per mode located the expected source anchors. Each suite returned 13 search result sets and 50 deduplicated 80-line page reads, totaling 165,154 UTF-8 bytes. The 41,290 token estimate rounds bytes divided by four up per investigation. File scans during searches are counted separately. Locations are one-based. A missing anchor fails the run. Additional matches still require human review for completeness and false positives.

The digest pass reads all inputs before timing. Inventory reuse affects file enumeration only. Both modes scan disk through the same Node code with uncontrolled filesystem caching. Node CPU excludes ripgrep. RSS includes prior samples. The timing difference cannot establish a cache benefit. No provider was invoked.

## Native and agent comparison protocol

The scripted graph path counts each serialized query response including the verified source line. Occurrence investigations use those lines directly. Definition, IPC and MCP investigations also read surrounding lines, merging adjacent ranges. The literal control retains the original 80-line pages. This compares retrieval strategies, including their read sizes. It does not isolate the effect of indexing.

Run `cargo test --offline --manifest-path desktop/src-tauri/Cargo.toml --test codemode graph_benchmark -- --ignored --nocapture` to build a disposable cache and compare graph-selected pages with literal discovery on one source digest. The graph's page-read timing excludes native query time, which is reported separately. A missing anchor fails the comparison. This is a scripted diagnostic. Provider acceptance requires paired chats.

The trial gate also requires at least 40% lower median elapsed time. Report that reduction separately from discovery calls and bytes. Failed or cancelled trials cannot pass. Use `kind` values `graph`, `search`, `read` and `readMany`, with a numeric `members` count for batches. Leave unavailable provider and transport measurements null.

- Record revision, source digest, machine, build profile, open tabs, active tasks, project size, ignore rules, provider, model, prompt and Code Mode state. Keep them fixed within a comparison. Record ce-ade and separately authorized smaller and larger projects independently.
- Prime native CPU sampling. Measure first successful index after starting a fresh process and acquiring the watch. Measure a same-process forced rebuild separately. For warm trials time a ready index request externally. The cached index duration describes the preceding build. Record file count, truncation, cancellation, backend CPU, working set, process-tree usage and graph disk size.
- Alternate graph off/on in paired order for at least ten independent chats per task and cache condition. Reject duplicate sample IDs, source changes, missing timings or mismatched pairs. Report failed and cancelled runs separately.
- Count provider tool IDs once, with inner searches, paged reads and readMany members tracked separately. Measure UTF-8 result text before transport wrapping. Keep provider input, cached input, output and any estimated source tokens separate.
- Collect monotonic local tool intervals and merge overlaps before calculating occupied wall time. Keep provider-reported inference, setup, approvals, transport and unknown time separate. Leave missing inference null. Never infer it by subtracting local time.
- Check each answer against the source locations, including all production and test callers. Score missing facts, unsupported links and stale locations as failures. For MCP verify merge, built-ins, optional Code Mode, filtering and config output in order.
- Report per-task median, nearest-rank p95 and sample count. Require equal or better correctness before claiming gains. Compare medians using 1 − enabled / disabled for positive controls. Require at least 50% fewer discovery calls and 40% less source context. Report regressions and direct search wins separately.
