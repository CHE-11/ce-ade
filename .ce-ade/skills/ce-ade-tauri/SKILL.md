---
enabled: true
name: ce-ade-tauri
description: Maintain ce-ade itself across the TypeScript and Rust boundary. Use for ce-ade Tauri command registration, invoke failures, payload mismatches, project-scoped native operations and backend error handling.
metadata:
  ce-ade-origin: user
---

# Trace a ce-ade native command

## Reconstruct the contract

Confirm the target is the ce-ade source tree. Check the frontend package manifest, pnpm lockfile, desktop/src-tauri/Cargo.toml and available Cargo lockfile for resolved versions. Check installed versions where accessible. Prefer a working sibling command from this checkout when choosing APIs.

1. Search desktop/frontend/src for the command string. Follow the UI caller to the invoke wrapper and its TypeScript types. Record the inputs, project identity, expected result and error handling.
2. Find the matching handler and its entry in `tauri::generate_handler!` in `desktop/src-tauri/src/lib.rs`. Follow the implementation into its Rust module. For a concrete example, trace `skills_list` through `skills::list` in `desktop/src-tauri/src/skills.rs`. Compare `skill_body` for a request carrying project, scope and folder.
3. Compare the actual serialized request and response with both declarations. Check rename attributes, argument casing, nested fields, omitted versus null values and error variants. A typed invoke return value alone cannot validate runtime data.

## Diagnose or change

- For an unknown command, check spelling, registration, build gates and whether the running desktop binary contains the handler. For invalid arguments, compare the payload at the call site with the handler before changing Rust logic.
- For a rejected operation, trace validation, project resolution and permissions. Retain existing scope and path checks. Keep sensitive paths and values out of errors shown to other projects.
- For a new command, follow the adjacent wrapper, state injection, registration and result conventions. Reuse the project's blocking-work pattern for expensive synchronous I/O. Release locks before awaiting unrelated work. Pair listeners and background jobs with cancellation or cleanup on close and project change.
- Carry the original project identity through asynchronous work. Guard late results at the UI owner. Ensure rejected calls clear loading state and produce an actionable message.

## Verify

Find adjacent Rust module tests and frontend wrapper or consumer tests. For changes, cover a valid request and a relevant rejected or malformed request. Use repository-defined checks when permitted. Exercise the actual desktop bridge when available, including switching projects during a pending call if applicable. Report the command, contract change, checks and outcomes. Separate mocked tests from live native evidence.

## Example prompts

- Add a Tauri command that returns project information in ce-ade.
- Find out why this ce-ade frontend invoke call is failing.
- Review this ce-ade Rust command and its TypeScript integration.
