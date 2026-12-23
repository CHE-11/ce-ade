# Live Companion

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

Enter the public HTTPS origin, desktop token and shared key in Companion or Chat Mode Sync. Remember this desktop optionally stores enrollment and grants in Windows Credential Manager. Select all projects, selected projects or one active chat. Include AI Chat independently. For AI Chat alone select no projects and enable Include AI Chat. Apply sharing permissions for sending, creation, decisions and stopping. Single-chat sharing pauses when that chat is inactive.

Open the same HTTPS address on your phone with its own token and the shared key. Mobile enrollment lasts for the session. Use Projects to pin or search, New chat to start work, and Needs Attention to review decisions. Provider keys stay on the desktop. Keep the main ce-ade window running. The panel can close.

Clients reconnect automatically and request fresh state. Offline messages are never queued. Submitted means the desktop accepted an action. Check the transcript for results. If delivery is uncertain, inspect desktop history before manually sending again. No request is replayed automatically.
