# Live Companion

## Connect through the relay

On the host desktop, open **Connect → Host workspaces on this computer**, select folders and start hosting. Choose a project or an individual workspace, check the permissions for one device, then create a one-time invitation. Scan the QR code on the phone and confirm the connection. The invitation is carried in a URL fragment. Keep the link private and cancel an unused invitation in Connect. Use a separate invitation for your laptop. **Revoke access** removes one device. Hosting can continue after both desktop windows close.

### Enroll a workspace host

For the encrypted v3 relay, the operator can set `COMPANION_ENROLLMENT_KEY` once to a randomly generated secret of at least 32 characters. Keep this key only on the relay and trusted operator machines. With the same secret in the operator environment, run `node server/enroll.mjs HOST_PUBLIC_ID` from the Companion directory for each host. Send just the resulting credential privately to that host. Paste it in **Enrollment credential** before starting, or set `CE_ADE_RELAY_ENROLLMENT` for the foreground CLI. The Connect and CLI profiles have separate IDs by default.

Each credential is bound to one public host ID. The host also has to prove possession of its device key. Changing the operator secret invalidates existing dynamic credentials on subsequent registrations. Static `COMPANION_DESKTOP_IDS` registrations remain valid independently. Enrollment does not authorize any phone or Controller. Pair those separately on the host.

For a headless host, issue a separate invitation for each device. For example, run `ce-ade daemon token --project PATH --allow agents --allow approve` on the host to let the phone use agent chats and answer approvals in that project. Open Companion on the same relay, choose **Open host workspaces** and paste the token. Select the same workspace and chat on either device to continue. Leave `ce-ade daemon serve` running on the host. Its desktop can be closed.

By default a new token only lists workspaces. Run `ce-ade daemon workspaces` on the host to find IDs. Use `--workspace UUID` in place of `--project PATH` for access to one checkout. An invitation without either selector covers all shared projects. Existing pairings keep their original grants. Use `ce-ade daemon devices` to check access, then revoke and re-pair to narrow a grant.

Choose **Add computer** to pair another host on this relay. Use the computer name and short ID to switch between hosts. **Disconnect** pauses the selected connection. **Forget** removes its shortcut from this browser profile. Use the host to revoke access.

Choose device permissions with repeated `--allow` flags. Use `read` for files and diffs, `write` for direct edits in managed worktrees, and `main` for direct edits in the original folder. Each editing grant includes reading. Give `tasks`, `terminal`, `commit`, `merge`, `publish`, `sync` and `discard` separately. The host must also enable the corresponding features when starting `serve`. Sync supports fetching and fast-forwarding the managed branch from origin. Discard removes a clean idle worktree and keeps the branch.

Use **Needs attention and recent results** to resume a pending request. Enable alerts on a push-enabled relay to open the relevant chat from a phone notification. Use **Ask** or **Plan** for a read-only turn. In an editable workspace, review the response before selecting **Build**. Type `@` and a partial filename to mention a host file.

File readers can inspect symbols on saved documents. The separate `language` grant enables diagnostics and formatting previews. The host must enable file access and `--terminal` and have the language server on PATH. Server tools can run project code as the host account. A device with only `language` has no interactive terminal. Accept a formatting preview into the local draft and save separately.

Reopen **Files** on the same device and browser profile to recover unsaved file edits. Each draft includes the original text and the edit in plain text in local site storage. **Save on host** or **Discard draft** clears it. If another device saved first, compare both versions with the original before choosing what to keep. If recovery is unavailable, keep the editor open until you save.

The host can grant file review with `--files`, direct editing with `--write-files`, or a named task with `--task NAME`. **Runs** shows simple root-level tasks without dependencies or environment overrides. Review the command before running it. Only enable `--terminal` for devices you trust with full shell access as your host user. A shell can access other folders and credentials. Use a dedicated account for isolation. Terminal output is a bounded text view. Disconnecting does not stop a process.

To control server chats from another ce-ade computer with no window on the server, follow [Run a server without a desktop](../README.md#run-a-server-without-a-desktop). Register the CLI host ID in the same relay allowlist. The following instructions cover interactive desktop and phone sharing under **Connect → Desktop sharing & phones**.

Open **Connect**, enter your relay's HTTPS address and select **Connect to relay**. Keep ce-ade running and awake. Closing the panel leaves the connection active. Use **Stop relay connection** to disconnect. Review **Sharing permissions** before approving a phone. Only project chats can be shared.

### Deploy the relay on DigitalOcean

1. In **Connect → Register this desktop**, copy the public desktop ID. Keep the desktop webview profile intact. Resetting its site storage creates a different ID.
2. Create one continuously running App Platform web service connected to your repository and branch. Use [.do/app.yaml](.do/app.yaml) as a template. It targets `CHE-11/ce-ade` on `main`. Change those fields for a fork and make sure the branch includes the relay code. Set the source directory to `companion`, Node 24, pnpm with the Companion lockfile, build command `pnpm install --frozen-lockfile && pnpm build`, run command `pnpm start`, HTTP port 3000 and health check `/healthz`. Keep one instance. The in-memory socket map is local to that instance.
3. In runtime settings set `COMPANION_DESKTOP_IDS` to the copied ID. Separate additional desktop IDs with commas. An empty list denies desktop registrations. Remove an ID and redeploy to withdraw registration. Keep any existing `COMPANION_DEVICES` configuration for legacy v2 clients. New phones require no deployment setting.
4. Deploy to a dedicated HTTPS origin. The assigned hostname works. Forward WebSocket upgrades for `/api/v3/relay` and `/api/v2/relay`. Disable request body logging and caching for enrollment. Check that `/healthz` returns `ok`. Use **Test relay** to check HTTP reachability, then **Connect to relay** to verify the WebSocket and desktop registration.
5. Choose **Pair a phone**. Scan the QR with the phone camera or open the relay origin and enter the nine-digit code. Request approval, compare the eight characters on both screens, then allow the phone. Reject unexpected requests or mismatches. Invitations expire after five minutes.
6. Open a shared chat over cellular. Restart the service and verify both endpoints reconnect. Trust the deployed website and its operators as they deliver client JavaScript. The relay sees routing metadata and temporary offers. Chat payloads are encrypted between endpoints. It keeps no durable chat history or offline queue. No database, persistent volume, VPN or inbound home port is needed.
7. Return to the same HTTPS origin in the same browser profile. On Desktops, Forget removes a machine, Disconnect ends its live session and keeps pairing, and the radio selects it. All desktops forgets, disconnects, or selects every machine. Use My computers to select another machine. To remove authorization, revoke it on the desktop. Forgetting a shortcut alone does not revoke access. Home screen apps may have separate site storage. Pair again if needed.

### Chat notifications

Deploy the updated relay and Companion together and update the desktop. Keep ce-ade awake and connected with **Connect → Chat Notifications → Send chat notifications** checked. Choose which chats to share. On each paired device open the desktop in Companion and choose **Settings → Notifications → Enable notifications**. On iPhone, first add Companion to the Home Screen and launch it there.

Opt-in applies to that desktop and browser profile. Closing the phone app or disconnecting the live session leaves alerts enabled. Disable them in Companion settings, revoke the device, or turn off sending in Connect. The existing **Test alert** checks browser permission while connected. To check background delivery, close Companion and finish a shared chat.

Tap a notification to open its shared chat. If the chat is unavailable, Companion shows the project list while it waits for an updated catalog.

On devices that support app icon badges, the badge follows the Needs Attention total for the open desktop. While Companion is closed, the most recent background notification supplies the count for its desktop. Changes that do not trigger an alert appear when Companion reconnects. The badge clears at zero.

The desktop stores a separate signing key and the paired devices' subscriptions locally. The relay forwards encrypted alerts containing the event type, opaque chat identifier and shared attention count to supported browser push services and sees the push endpoint and timing. It needs outbound HTTPS access. No chat text, project names or new server secrets are required.

### Upgrading from local connections

Use the relay website on Wi-Fi and cellular. The desktop no longer serves a phone website or listens on a local port. Existing standalone relay approvals still work. Pair phones that used a local connection or a linked approval again through the relay. Replace any old home-screen shortcut with the relay URL.

If you configured a proxy for the old desktop listener, retire that forwarding rule. Remove trust for any local certificate authority used only for that connection on your phones. Updating ce-ade does not change phone settings or delete old certificates.

## Checking a checkout

Run `pnpm type-check` in `companion` to regenerate Next.js route types before checking TypeScript. Stop your own Companion development server first if it is holding the development type cache. The desktop development server is separate.

## Existing v2 relay enrollment

Run one Node 24 service from this directory. Next.js serves the phone interface and the same process handles /api/v2/relay. Both clients connect outbound. No database or persistent data volume is needed. Update the desktop and website together. Previous hosted snapshots and pending prompts are not imported. Review local chat history before resubmitting work.

## Provision devices

On a trusted machine run `pnpm enroll personal office desktop phone mobile`. Append more name and role pairs for additional devices. Save each private token separately. Use one name and token per installation. Copy only the JSON array of account, device, role and tokenHash entries into the server's COMPANION_DEVICES runtime setting. An empty list denies all connections. Never commit tokens or share the encryption key with the service.

Generate a separate shared key on a trusted client with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Back it up and transfer it privately to your devices. Every mobile device in the account can read all shared content.

To rotate one token generate a new entry for that device and replace the old entry. Remove an entry to revoke a device. Restart the service to apply changes. Reconnect with the new token. Rotate the shared key on all clients if compromised. Previously downloaded copies cannot be withdrawn.

## Hosting

Use a frozen pnpm install from the companion lockfile. Build with `pnpm build` and run `pnpm start`. Use a single instance, HTTPS and a trusted host. Forward WebSocket upgrades and allow idle connections for at least 60 seconds. Limit connection rates at the proxy. The service sees device names, session IDs, routing metadata and traffic sizes. Application payloads are encrypted by the clients. The website host must be trusted because it supplies the phone code.

- On a Droplet or self-managed host, configure COMPANION_DEVICES for the service, proxy HTTPS to its private port (PORT defaults to 3000), and restrict direct port access.
- On DigitalOcean App Platform use one web service rooted at companion, with the build and run commands above. Set COMPANION_DEVICES as an encrypted runtime value. Verify WebSocket forwarding.
- For development use `pnpm dev` on 127.0.0.1. The server uses Next's bundled WebSocket implementation. Run the integration suite when upgrading Next.

## Connect

Enter the public HTTPS origin, desktop token and shared key in Companion or Chat Mode Sync. Remember this desktop optionally stores enrollment and grants in Windows Credential Manager. Select all projects, selected projects or one active project chat. AI Chat and Chat Mode conversations stay on the desktop. Apply sharing permissions for sending, creation, decisions and stopping. Single-chat sharing pauses when that chat is inactive.

Open the same HTTPS address on your phone with its own token and the shared key. Mobile enrollment lasts for the session. Use Projects to pin or search, New chat to start work, and Needs Attention to review decisions. Provider keys stay on the desktop. Keep the main ce-ade window running. The panel can close.

Text left unsent in a desktop chat appears in the phone's message input when you open that chat. Sharing must allow sending. Sending it from the phone also sends the desktop attachments and clears the desktop input, unless the draft changed on the desktop in the meantime. Phone edits stay on the phone until sent. Drafts over 32,000 characters are not synced.

While an agent is working, use **Queue** in a host workspace or the **Queue message** button in a shared desktop chat. You can queue up to 20 follow-ups per chat. Open the queued messages list to remove a follow-up. In a host workspace, **Stop and clear queue** also discards pending follow-ups. The desktop or workspace host runs accepted messages in order, even if you close Companion. Queues are kept in memory and do not survive a host restart. Update the desktop or host if the queue action is missing.

Clients reconnect automatically and request fresh state. Offline messages are never queued. Submitted means the desktop accepted an action. Check the transcript for results. If delivery is uncertain, inspect desktop history before manually sending again. No request is replayed automatically.
