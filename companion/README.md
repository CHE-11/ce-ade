# CE-ADE Companion

A mobile companion for accessing CE-ADE desktop sessions from an iPhone over a private Tailscale network.

> **Development preview.** The static frontend and optional desktop feature exist. The automated mobile workflows use demo data. Keep remote access off until key trust, recovery, authorization, network and device tests pass.

## Intended architecture

```text
iPhone Home Screen web app
        |
        | HTTPS / SSE over Tailscale
        v
Desktop's private HTTPS hostname
        |
        | Tailscale Serve
        v
Loopback-only desktop companion service
        |-- Static frontend assets
        |-- WebAuthn authentication and sessions
        |-- Authorized desktop operations
        |-- Session events and state synchronization
        `-- Optional Web Push sender
```

Each desktop owns its projects, sessions, credentials and authorization decisions. The iPhone loads the exported web application from that desktop's HTTPS origin. The desktop remains responsible for executing operations and validating every request.

The proposed deployment uses a separate origin per desktop. It requires no public inbound port or public tunnel.

## Development

### Prerequisites

- Node.js 22.12 or later in a supported release line, subject to the final dependency versions.
- pnpm matching the version selected by the project maintainers.
- A desktop build that provides the companion service for integration testing.
- Tailscale on the desktop and iPhone for private deployment.
- Two compatible physical FIDO2 security keys for enrollment and recovery testing.

### Install and run

Run these commands from the companion repository root.

```sh
pnpm install
pnpm dev
```

Open `http://127.0.0.1:3000` on the development computer. The proposed development server binds to loopback. Keep it local. Use the production export and private HTTPS service for phone testing.

Commit the reviewed `pnpm-lock.yaml` when establishing the dependency set. Once it exists, use reproducible installation in CI and release builds.

```sh
pnpm install --frozen-lockfile
```

### pnpm workflows

| Command | Expected result |
|---|---|
| `pnpm dev` | Start the local Next.js development server |
| `pnpm lint` | Run ESLint |
| `pnpm type-check` | Check TypeScript without emitting files |
| `pnpm test` | Run the automated test suite once |
| `pnpm e2e` | Run browser tests with Dev running |
| `pnpm build` | Generate the static production export in `out/` |

Use `pnpm verify` for type-checking, lint, Vitest and the static export. In development select **Explore demo** to use in-memory fixtures. Production excludes this entry point. For loopback development only, set COMPANION_PROXY=1 before starting Dev to forward /api/v1 to 127.0.0.1:41731. This does not change desktop origin checks or make localhost a registered WebAuthn origin. Verify real sign-in through the private HTTPS origin.

## Mobile Chat

Use the **Run Dev with Companion** task from the desktop project. Check for an existing dev run first. The launcher will reveal a running window without changing its compiled features. If that window lacks companion support, end that run before starting the companion task. The ordinary desktop build remains available without the feature.

The Windows companion build uses `companion/` in the desktop repository and its own pnpm lockfile by default. Set `CE_ADE_COMPANION_DIR` to the absolute mobile checkout path for a different layout. Install Node.js and the project's pinned pnpm before compiling. Cargo invokes the frozen mobile installation and static build on input changes. It embeds the verified export and inventory in the executable. The desktop checks and installs assets when opening Companion settings or enabling the service. Disable chat before using **Advanced → Repair website**. Rebuild the desktop to pick up a new export. The installed app serves files directly without Node.js.

1. Sign in to the same private Tailscale network on Windows and iPhone. Restrict HTTPS access to your approved devices, enable MagicDNS and HTTPS, and inspect `tailscale serve status` before assigning a route. Keep Funnel off.
2. In **Settings → Application → Companion**, verify the detected private hostname, select only projects you intend to share, then enable mobile chat. Changing the checklist disconnects the current session. Enable again to apply the selection. Keep this desktop window open while using the phone. The service starts disabled after restart.
3. For a dedicated HTTPS origin, use `tailscale serve --bg http://127.0.0.1:41731` and verify the displayed origin matches the desktop exactly. Do not overwrite another application's route.
4. Show the QR code and open the private URL on the iPhone. In Safari choose **Share → Add to Home Screen**, then open that installation. Use **Register security key** on the desktop and enter its single-use code on the phone within two minutes. Repeat with a separate backup YubiKey. The QR contains only the URL.
5. Use the drawer to choose a project or search conversations. The plus button creates a chat. Persistent permission decisions require a fresh security key assertion. Check the live chat before repeating an uncertain operation.
6. For optional push, set `CE_ADE_PUSH_CONTACT` to a valid `mailto:` address before launching CE-ADE. In the installed web app open **Conversations → Desktops and notifications**, choose events and grant permission. Test delivery from the desktop. Notifications use the desktop sender and Apple Web Push.

**Recovery.** Use **Revoke access** to disconnect a lost phone and retire its subscription. Remove a missing key and register a replacement locally. If both keys are lost, use **Local recovery** and confirm the exact origin. Enroll both keys again after changing the desktop hostname. Revoke before disabling the service and remove only its dedicated mapping in Tailscale Serve.

**Troubleshooting.** If the service cannot start, check that port 41731 is free and Tailscale is signed in. If trust metadata is unavailable, check the clock and network and use **Advanced → Refresh metadata** after any rate limit clears. Only signed, current metadata with supported attestation can authorize enrollment. When iPhone enrollment fails, verify the key model and Safari attestation support. Keep mobile access off until both keys and recovery have been tested.

### Current wire protocol

`src/lib/api.ts` defines version 1. Authenticated GET `/api/v1/snapshot` and SSE `/api/v1/events` carry authorized projects, capabilities and conversation summaries. Events are replacement snapshots ordered by service epoch and sequence. With `historyPages`, POST `chats/{id}/history` with the supplied cursor and turn. Each response supplies up to 80 source entries rendered as messages and a cursor for the preceding page. Stop at a null cursor. Never reuse a cursor for another chat.

POST under `/api/v1/` supports `auth/{register,login}/{options,verify}`, `auth/logout`, `chats`, `chats/{id}/messages`, `turns/{id}/cancel`, `approvals/{id}` and `questions/{id}`. Commands require an exact origin and an Idempotency-Key UUID. The desktop reserves each command UUID in SQLite before dispatch. The receipt binds its path and JSON body to that UUID. Retries return a stored result or conflict if the action is still uncertain. Results expire after 24 hours with HTTP 410. Receipt rows are retained to prevent reuse. The tab stores only fingerprints and retry UUIDs in session storage. Retrying the same command in that tab after reload can reuse its receipt. A different decision for the same assignment is blocked while unresolved. Check the desktop if the tab was closed or the bridge restarted. Conflicts return HTTP 409. Check the live desktop before retrying an uncertain command. Project and chat identifiers persist in the local desktop profile.


## Private hosting with Tailscale HTTPS

### Prepare the network

1. Install Tailscale on the desktop and iPhone. Sign both devices into the intended tailnet.
2. Confirm that the desktop has a stable, unique machine name. Enable MagicDNS and HTTPS certificates through the tailnet administration settings as needed.
3. Restrict tailnet access to approved users and devices and the intended HTTPS port. Review existing broad grants before deployment.
4. Start the packaged desktop companion service on a loopback address. Confirm its actual port and that it serves both the application and its backend routes.
5. Record the desktop's complete Tailscale DNS hostname. Use this hostname consistently for installation and WebAuthn enrollment.

### Configure Tailscale Serve

The following example assumes the desktop service listens on `127.0.0.1:41731`. The optional Rust feature binds this loopback port. Confirm the installed Tailscale CLI syntax and the desktop's actual listener before applying the example.

```sh
tailscale status
tailscale serve status
tailscale serve --help
```

Review existing Serve mappings first to avoid replacing another application. For a dedicated desktop HTTPS origin, the proposed forwarding command is

```sh
tailscale serve --bg http://127.0.0.1:41731
tailscale serve status
```

Open the HTTPS URL reported by Serve. An illustrative address is `https://workstation.example-tailnet.ts.net/`.

- Keep Tailscale Funnel disabled for this service. Do not expose the loopback listener through router port forwarding or a public reverse proxy.
- Confirm that the proxy forwards server-sent events if the desktop implementation uses them.
- Configure the service with its canonical external HTTPS origin. Validate trusted proxy handling, request origins and authorized hosts.
- Require application authentication even for clients that can reach the desktop through Tailscale.
- Enable the desktop service after reboot and remains available while the desktop is awake. Sleeping or powered-off desktops cannot serve active requests.

### Check exposure

From the authorized iPhone, open the private HTTPS URL and confirm that Safari trusts the certificate without an exception. Confirm that protected resources remain unavailable before authentication.

Disconnect Tailscale on the phone and attempt a fresh request. The desktop service should be unreachable through the private address. Repeat with an unauthorized tailnet identity where available. A previously cached application shell may still appear, but it must provide no live desktop access.

For decommissioning, inspect `tailscale serve status` and remove only the companion mapping using the installed CLI's supported removal syntax. Revoke associated sessions and subscriptions on the desktop. Avoid resetting unrelated Serve mappings.

## Install on iPhone

1. Connect Tailscale and open the desktop's exact HTTPS URL in Safari.
2. Check that the hostname belongs to the intended desktop and that no certificate warning appears.
3. Choose **Share → Add to Home Screen**. Enable **Open as Web App** if offered.
4. Give the installation a desktop-specific name, such as **CE-ADE Workstation**, and select **Add**.
5. Launch the new Home Screen icon. Complete pairing and authentication from this installed context. Safari and the installed web app may require separate sign-in.
6. If notifications are implemented, use the application's explicit notification enablement control and respond to the iOS permission prompt.

Target iOS 16.4 or later for Home Screen Web Push testing. Confirm actual support on the installed iOS version and device. Notification permission is optional. The application should remain usable when permission is denied.

Push delivery requires a working sender, an authenticated subscription and access to the relevant push infrastructure. Private inbound hosting does not eliminate outbound push dependencies. Keep lock-screen messages generic. Opening a notification should authenticate the user and retrieve current desktop state before presenting any action.

## Enroll physical security keys

The following procedure assumes a desktop-managed WebAuthn implementation with explicit local pairing approval. The final desktop controls and supported key models remain unverified.

### Before enrollment

- Obtain two separate physical FIDO2 keys compatible with the iPhone's NFC or wired connection.
- Configure user verification on each key using its supported PIN or biometric mechanism.
- Confirm that both key models satisfy the desktop's attestation policy.
- Keep the backup key in a secure location separate from the primary key after enrollment.

### Initial pairing

1. Sign in locally on the intended desktop and initiate companion pairing.
2. Open the installed companion on the iPhone and verify its desktop hostname.
3. Choose Register security key on the desktop and enter the code on the iPhone.
4. Complete the single-use pairing challenge within its proposed two-minute lifetime. Restart pairing if it expires.
5. Choose the external security key option in the system authentication prompt. Connect or tap the primary key and complete user verification.
6. Register the backup key through the approved enrollment flow. Keep a record of the credential fingerprints.
7. Confirm on the desktop that two approved registrations are present. Sign out and test each physical key independently before enabling normal remote access.

The proposed policy requires verified hardware attestation, user presence and user verification. It rejects unverifiable attestation and backup-eligible or backed-up credentials. Browser prompts alone cannot establish physical key provenance. The desktop must validate the evidence against its trusted metadata and hardware policy.

Some browser and key combinations may suppress required attestation. Treat an unsupported combination as an enrollment failure. Verify compatibility before relying on the deployment. Two credential registrations alone cannot conclusively establish that two separate physical devices were used.

### Routine authentication

Open the installed companion, select the intended desktop if applicable and authenticate with a registered physical key. Enter a key PIN only in the trusted system authenticator prompt. The companion must never request or store that PIN directly.

Proposed server-enforced limits are a 60-second authentication challenge, 15 minutes of inactivity, eight hours of absolute session lifetime and authentication within the previous five minutes for sensitive approvals or credential changes. Confirm the implemented policy before release.

### Lost key or recovery

**One key lost**

1. Authenticate with the registered backup key.
2. Revoke the missing credential immediately and invalidate affected sessions and live connections.
3. Review the desktop audit history for unexpected access.
4. Register a replacement physical key using fresh authentication. If the two-key requirement blocks remote management, complete replacement locally on the desktop.
5. Test both remaining keys independently and store the backup separately.

**All keys lost**

1. Use the locally authenticated recovery process at the physical desktop.
2. Disable remote access and invalidate all previous credentials, pairing challenges, sessions and affected notification subscriptions.
3. Repeat initial enrollment with two approved physical keys.
4. Confirm that previous credentials and sessions no longer work before restoring remote access.

The proposed recovery policy provides no email, SMS, password or recovery-code bypass. If local recovery is unavailable, keep remote access disabled until the desktop maintainer provides a verified recovery procedure.

**Phone lost**

Remove the phone's tailnet access, revoke its desktop sessions and push subscriptions, and review recent activity on every paired desktop. Revoke any physical key lost with the phone. Install and authenticate again on the replacement device.

## Use multiple desktops

Assign each desktop a distinct, stable HTTPS hostname. For example

| Desktop | Example HTTPS origin | WebAuthn RP ID |
|---|---|---|
| Workstation | `https://workstation.example-tailnet.ts.net` | `workstation.example-tailnet.ts.net` |
| Laptop | `https://laptop.example-tailnet.ts.net` | `laptop.example-tailnet.ts.net` |

Install each origin separately and use distinct Home Screen names. Pair and register both physical keys independently with each desktop. The same physical keys may be registered on multiple desktops if permitted by policy, with separate credentials for each relying party.

Keep sessions, drafts, event cursors, caches and notification subscriptions scoped to their desktop. Identical project or session identifiers on different machines must never cause cross-desktop access. Verify the target desktop before submitting prompts or approving operations.

A hostname change can invalidate the existing WebAuthn relying-party relationship. Plan a locally authorized migration or re-enrollment before renaming a desktop. Do not broaden the RP ID to a shared parent domain.

A unified installation with a desktop switcher and shared notifications would require an additional trusted routing and identity design. That integration is unverified and outside this per-desktop deployment procedure.

## Troubleshooting

| Symptom | Checks and corrective action |
|---|---|
| pnpm reports a missing script | Confirm the working directory and inspect the actual `package.json`. Use the pinned pnpm release. |
| Frozen installation fails | Check the selected pnpm version and whether the committed lockfile matches the dependency manifest. Review dependency changes before regenerating it. |
| Build produces no `out/` | Confirm static export configuration and inspect build errors for unsupported server-dependent routes. |
| Page loads without styling or scripts | Verify the complete `_next/` directory, resource paths, MIME types and packaged asset location. |
| Refreshing a nested URL returns 404 | Check exported directory indexes and the desktop service's trailing-slash routing. |
| Desktop URL is unreachable | Check desktop power, Tailscale connectivity, MagicDNS, access grants, Serve status and the loopback service port. |
| Safari reports a certificate problem | Use the exact Serve hostname and verify HTTPS certificate availability and device time. Do not bypass certificate warnings. |
| Pairing expires | Start a fresh locally approved challenge and confirm that both devices have accurate clocks. |
| Security key is rejected | Check the RP ID, exact origin, key connection, user verification, supported model and attestation result. Preserve the physical-key requirement. |
| Login succeeds but events stop | Verify SSE forwarding, session expiration and mobile resume handling. Reconnect and fetch authoritative state before retrying an operation. |
| An approval appears twice | Refresh the authoritative decision state. Check event deduplication and server-side idempotency before resubmitting. |
| Home Screen app shows an older version | Check service worker activation, HTML cache headers and packaged asset versions. Allow pending work to finish before reloading. |
| Notifications are missing | Check Home Screen installation, iOS permissions, subscription registration, sender configuration and outbound connectivity. |
| A notification opens the wrong desktop | Disable the affected subscription and investigate origin and desktop identity mapping before re-enabling it. |

When collecting diagnostics, record the desktop build, frontend build, iOS version, browser context, approximate time and sanitized error identifier. Exclude credentials, cookies, authentication challenges, session contents and private project data.

## Verification before release

Run these checks in a test environment using non-sensitive projects. Record the build versions, device models, key models, outcome and any remaining limitations. The following checks are pending.

### Build and packaging

- [ ] A clean frozen installation, lint, type check, tests and production build succeed.
- [ ] The packaged desktop serves the application without a development server or source checkout.
- [ ] Direct navigation, refresh, icons, manifest and service worker work from the private HTTPS origin.
- [ ] Updating the desktop replaces stale assets while preserving compatible active work.
- [ ] Restoring the previous compatible release succeeds in a rollback rehearsal.

### Network and authentication

- [ ] An authorized phone reaches the intended desktop over Tailscale with a trusted certificate.
- [ ] An unauthorized device and a phone outside the tailnet cannot reach the private service.
- [ ] Unauthenticated requests cannot read protected state or establish an authorized event stream.
- [ ] Both approved physical keys authenticate independently. Unsupported authenticators, canceled prompts, stale challenges and revoked credentials fail safely.
- [ ] Idle expiration, absolute expiration and fresh authentication requirements apply to both HTTP operations and live connections.
- [ ] Revoking a key terminates affected sessions and connections. Backup-key replacement and locally authenticated recovery work as documented.

### End-to-end workflow

- [ ] Install the application, pair a desktop, authenticate, select a project, create a session and send a harmless test prompt.
- [ ] Answer a question, review an approval, inspect a diff and archive the completed test session.
- [ ] Cancel a running test operation and confirm the desktop's final state.
- [ ] Disconnect during streaming, reconnect and confirm that output resumes without missing or duplicated content.
- [ ] Simulate an uncertain submission result and confirm that reconciliation prevents duplicate execution.
- [ ] Submit competing approval decisions and confirm that the desktop records one authoritative outcome.
- [ ] Test two desktops with overlapping session identifiers and confirm complete separation of state and actions.

### iPhone and notifications

- [ ] Test Home Screen launch, keyboard behavior, safe areas, scrolling, Dynamic Type and VoiceOver.
- [ ] Suspend and resume the application. Verify that current desktop state is retrieved before actions are enabled.
- [ ] Launch offline and confirm that unavailable operations are disabled and sensitive responses are absent from persistent caches.
- [ ] Test notification permission denial, background delivery, duplicate events, subscription renewal and revocation where push is implemented.
- [ ] Tap a notification and confirm the correct desktop opens, authentication is enforced and no approval executes automatically.

## Additional integration checks

**Permissions.** A desktop advertising capabilities.actionVerification requires an authenticated POST to /api/v1/auth/action/options for a persistent decision. The request includes the exact path, body and UUID. The resulting single-use assertion goes in the proof field on submission and expires after 60 seconds. The owner must still validate project, path, turn, assignment revision, expiration, request status and allowed scope atomically against desktop decisions. Restricted requests and files must be suppressed before serialization. Redaction in the UI is a second precaution.


**Notifications.** On Windows set CE_ADE_PUSH_CONTACT to a valid mailto: contact for VAPID before starting the desktop. Without this contact, or if Windows credential storage is unavailable, the server omits pushKey. The owner can save one subscription per desktop origin and choose events in Desktops and notifications. The desktop uses Windows credential storage for VAPID and subscription details. Only https://web.push.apple.com endpoints are accepted. Redirects are disabled. Payloads contain only opaque chat and event IDs. Temporary network and server failures retry twice. HTTP 404 and 410 retire subscriptions. Revoke access before retiring a phone. On an installed iPhone test background and closed-app delivery, generic lock-screen text, denial, badge clearing, offline unsubscribe, subscription replacement and routing between two independent origins.

**Windows native tests.** In a dedicated Windows PowerShell session in the desktop src-tauri directory, set $env:CE_ADE_TEST_MANIFEST="1" for the test process. Set $env:CE_ADE_TEST_ASSETS to the absolute path of the companion out directory to include static serving checks. Run cargo test --lib --features companion companion::. This opts the test executable into Common Controls 6 for TaskDialogIndirect. Keep the manifest override unset for normal builds. If Windows reports 0xc0000139 before the test harness starts, record the executable, inspect Application Popup loader events and compare imported entry points against the deployed runtime versions. Do not replace system DLLs or treat compilation as a passing test. Verify the feature-disabled desktop separately.

**Release gate.** Test disabled startup, owner-window shutdown, session revocation during SSE, request limits, cross-project denial, replay and simultaneous desktop/mobile decisions. Audit logs must exclude prompts, proofs and credentials. Verify both physical keys on both private origins over cellular. QR pairing, individual credential removal, loss recovery and desktop Web Push delivery require physical-device verification.
