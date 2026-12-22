# Hosted companion

Run this Next.js app separately from the desktop. Use a private PostgreSQL database and expose only the Next.js application over HTTPS. Set DATABASE_URL for the server and provisioning shell. Install with pnpm install --frozen-lockfile here.

1. Run `pnpm enroll personal office desktop` and `pnpm enroll personal phone mobile`. The first invocation creates the tables. Each command prints a distinct secret once. Use a unique device name per installation. Keep tokens private.
2. Generate a separate random 32-byte encryption key on a trusted client with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Share the same key securely across devices in this account. Keep a backup.
3. Run `pnpm dev` for local development or `pnpm build` then `pnpm start` behind HTTPS. Limit request sizes and rates at the reverse proxy.
4. Connect from the desktop Companion panel or Chat Mode Sync with the trusted server origin, desktop token and encryption key. Choose **All projects** to include future local projects, **Selected projects** for a fixed selection, or **One active chat** for a saved conversation. **Include AI Chat** shares managed Chat Mode history independently. To share only AI Chat, choose **Selected projects**, clear the selection and check **Include AI Chat**. Select **Remember this desktop** when connecting to restore credentials and sharing permissions from Windows Credential Manager across restarts. Single-chat sync pauses while that chat is inactive. Disconnect and forget removes saved enrollment.
5. Open the hosted site with the mobile token and shared key. Select a conversation by desktop and title. A queued message waits for that same desktop to reconnect and share the same chat with prompts allowed.
6. Run `pnpm enroll personal phone revoke` to revoke that device and cancel its queued prompts. This cannot retract downloaded copies or rotate the shared key.

## Mobile workflow

- In Projects, filter by desktop or project and search by title. Star projects to save them in Pinned on this device. Recent lists up to 30 matching conversations by last activity. Each desktop lists the actions it allows.
- Tap **New chat** or the plus beside a project to choose an agent and send a first message. Starting chats requires sending permission. When **Stop running chats** is enabled, open a running conversation and confirm **Stop** to cancel that response. A delayed stop cannot cancel a later response.
- Needs Attention puts decisions above activity. The badge counts conversations waiting for input. Approval choices can change future desktop permissions. Plan builds and revision prompts also require sending permission.
- AI Chat uses the selected desktop's configured provider. New conversations appear in Unfiled. Provider keys stay on the desktop.
- Settings controls System, Light and Dark appearance. Disconnect clears the local session and keeps the appearance preference. It does not cancel queued commands or revoke a device.

All-project access is off by default. Every enrolled device in the account can read shared project names, messages, tool requests, plans and questions. Use a private account with trusted devices. Use **Apply changes** to update project sharing and actions. Pending commands are checked against the current permissions. Old snapshots may remain visible offline. Keep the main desktop window running. The panel itself may close.

## Upgrades and token rotation

The version 2 encrypted catalog and structured commands reuse the existing snapshot and command tables. Update the server, desktop and mobile clients together. No new database migration is needed for deployments already using claim IDs and deadlines. Existing saved single-chat grants remain single-chat grants.

Before updating an existing deployment, stop old clients and run `pnpm enroll personal office migrate` with DATABASE_URL set. The migration adds claim IDs and deadlines. Existing unresolved claims require review. Upgrade the desktop and web clients together.

Run `pnpm enroll personal office rotate` to replace the desktop token while preserving history. Reconnect with the newly printed token and original encryption key and grant sharing again. Rotation invalidates the old token immediately. Revocation disables the device and cancels pending work, but cannot stop a provider that already received a prompt.

## Limitations

This is an operator-provisioned preview. Mobile credentials remain session-only. Desktop persistence is opt-in. The account is a server-side namespace. All devices in one namespace can read all shared snapshots. Device names, routing IDs and command states are visible to the server. Shared content includes conversation text and review details. Disconnecting stops updates and leaves uploaded copies intact.

A claim interrupted before dispatch becomes eligible again after 60 seconds. An interrupted dispatch pauses that chat’s queue. Check the transcript and choose **Resume queue without replay** before sending further prompts. Check local history before resubmitting. Submitted means handed to the local chat action. Check the synchronized transcript for the actual result. Do not expose the preview to untrusted users.
