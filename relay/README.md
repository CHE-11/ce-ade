# ce-ade relay

The Node.js 24.6+ service forwards encrypted frames between devices. It serves `GET /healthz` and WebSocket upgrades at `/api/v5/relay`. It has no phone pages, scripts, database or administration API. A single process owns the live routes and short-lived invitations.

## Deploy

1. Reserve different HTTPS origins for the relay and the [static phone app](../companion/README.md). Use separate deployment credentials. The relay service must have no write access to the static site, its DNS or its release pipeline.
2. Deploy [the service template](.do/app.yaml) as its own DigitalOcean app. Check the repository and branch. Use source directory `relay`, build with `pnpm install --frozen-lockfile` and run `pnpm start`. Use one instance and port 3000 behind HTTPS. Keep deployment approvals separate from the phone site.
3. Set `COMPANION_ORIGIN` to the exact trusted phone origin, e.g. `https://phone.example.org`, without a trailing slash. Without it only clients that omit Origin (such as the native daemon) can connect. Origin checks are a browser safeguard. Device trust is enforced at the endpoints.
4. Configure Agent registration below and deploy. Verify that `/healthz` returns `ok`, the root returns 404 and the proxy supports WebSocket upgrades and idle connections. Keep the service port private. Set `TRUST_DO_INGRESS=true` only behind DigitalOcean ingress that sets the client address. Otherwise use the default socket address. Limit connections at the edge and avoid logging request bodies or credentials. The service also caps sockets per address, unauthenticated sockets, joins, pairing codes and failed registrations per minute, and closes a peer that has not finished its handshake within 30 seconds.
5. Enter the relay and trusted Companion addresses in **Connect**. Enable remote access only for intended projects. Pair each Controller on the updated clients.

## Register Agents

Get each Agent's public ID from **Connect → Copy computer ID** or `ce-ade daemon id`. Set `COMPANION_DESKTOP_IDS` to a comma-separated list of these IDs and restart the relay. Each registration requires an allowed ID and fresh P-256 and ML-DSA-65 signatures from that computer. An empty list denies all Agents. Controllers need no entry.

For v5, stop old daemons and update the desktops first. Collect the new IDs from the updated daemons. Replace the previous allowlist and remove any old shared secret. Each new ID fingerprints both signing keys. There is no conversion from an old ID alone. On an Agent waiting for approval, choose **Retry** after the relay restarts. To revoke hosting, remove the ID and restart the service. Use **Remove access** on the Agent to revoke a paired Controller independently.

## Trust and upgrades

The relay sees routing identifiers, public keys, timing, sizes, pairing codes and push delivery metadata. It can drop, delay or misroute traffic. It cannot supply the phone client or its update manifest. The Agent verifies pairing, authorization and every encrypted request locally. Compare both screens for numeric pairing. Keep QR links private.

Upgrade service and devices together. V5 rejects older wire traffic. Updated desktops retire earlier grants while retaining project settings. Use Node.js 24.6 or later for ML-DSA verification. Stop the old service and restart existing daemons on the updated version before pairing again. Restoring old credentials or an old deployment can restore earlier trust.

## Local development

Run `pnpm install` here, then `pnpm dev` (loopback port 3001) and `pnpm test`. Allow the debug Agent's computer ID. Start Companion separately on port 3000. The local relay for **Run Dev Pair** uses its own port and disposable identities.
