# Hosted companion

Run this Next.js app separately from the desktop. Use a private PostgreSQL database and expose only the Next.js application over HTTPS. Set DATABASE_URL for the server and provisioning shell. Install with pnpm install --frozen-lockfile here.

1. Run `pnpm enroll personal office desktop` and `pnpm enroll personal phone mobile`. The first invocation creates the tables. Each command prints a distinct secret once. Use a unique device name per installation. Keep tokens private.
2. Generate a separate random 32-byte encryption key on a trusted client with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Share the same key securely across devices in this account. Keep a backup.
3. Run `pnpm dev` for local development or `pnpm build` then `pnpm start` behind HTTPS. Limit request sizes and rates at the reverse proxy.
4. Connect from the desktop Companion panel or Chat Mode Sync with the trusted server origin, desktop token and encryption key. Choose a saved chat. Enabling remote prompts permits other enrolled clients to run prompts in that chat under its existing permissions. The main desktop window keeps sharing after you close the panel. Select **Remember this desktop** to restore the token, key and one chat grant from Windows Credential Manager across restarts. The separate remote prompt permission is part of the saved grant. Sync waits while that chat is inactive. Reopen the matching chat to resume. Disconnect and forget removes saved enrollment.
5. Open the hosted site with the mobile token and shared key. Select a conversation by desktop and title. A queued message waits for that same desktop to reconnect and share the same chat with prompts allowed.
6. Run `pnpm enroll personal phone revoke` to revoke that device and cancel its queued prompts. This cannot retract downloaded copies or rotate the shared key.

## Upgrades and token rotation

Before updating an existing deployment, stop old clients and run `pnpm enroll personal office migrate` with DATABASE_URL set. The migration adds claim IDs and deadlines. Existing unresolved claims require review. Upgrade the desktop and web clients together.

Run `pnpm enroll personal office rotate` to replace the desktop token while preserving history. Reconnect with the newly printed token and original encryption key and grant sharing again. Rotation invalidates the old token immediately. Revocation disables the device and cancels pending work, but cannot stop a provider that already received a prompt.

## Limitations

This is an operator-provisioned preview. Mobile credentials remain session-only. Desktop persistence is opt-in. The account is a server-side namespace. All devices in one namespace can read all shared snapshots. Device names, routing IDs and command states are visible to the server. Only text is shared. Disconnecting stops updates and leaves uploaded copies intact.

A claim interrupted before dispatch becomes eligible again after 60 seconds. An interrupted dispatch pauses that chat’s queue. Check the transcript and choose **Resume queue without replay** before sending further prompts. Check local history before resubmitting. Submitted means handed to the local chat action. Check the synchronized transcript for the actual result. Do not expose the preview to untrusted users.
