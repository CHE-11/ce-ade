# Live Companion

## Choose a connection

In the desktop **Connect** panel choose **Direct Wi-Fi** for your local network or **Relay** for access over cellular. Each service starts and stops separately. Switching tabs leaves the other service running. Neither starts automatically. Both share one set of sharing permissions. Review those permissions before approving a new device. Keep ce-ade running and awake.

### Deploy the relay on DigitalOcean

1. In **Connect → Relay → Register this desktop**, copy the public desktop ID. Keep the desktop webview profile intact. Resetting its site storage creates a different ID.
2. Create one continuously running App Platform web service connected to your repository and branch. Use [.do/app.yaml](.do/app.yaml) as a template. It targets `CHE-11/ce-ade` on `main`. Change those fields for a fork and make sure the branch includes the relay code. Set the source directory to `companion`, Node 24, pnpm with the Companion lockfile, build command `pnpm install --frozen-lockfile && pnpm build`, run command `pnpm start`, HTTP port 3000 and health check `/healthz`. Keep one instance. The in-memory socket map is local to that instance.
3. In runtime settings set `COMPANION_DESKTOP_IDS` to the copied ID. Separate additional desktop IDs with commas. An empty list denies desktop registrations. Remove an ID and redeploy to withdraw registration. Keep any existing `COMPANION_DEVICES` configuration for legacy v2 clients. New phones require no deployment setting.
4. Deploy to a dedicated HTTPS origin. The assigned hostname works. Forward WebSocket upgrades for `/api/v3/relay` and `/api/v2/relay`. Disable request body logging and caching for enrollment. Check that `/healthz` returns `ok`. Use **Test relay** to check HTTP reachability, then **Connect to relay** to verify the WebSocket and desktop registration.
5. Choose **Pair a phone**. Scan the QR with the phone camera or open the relay origin and enter the nine-digit code. Request approval, compare the eight characters on both screens, then allow the phone. Reject unexpected requests or mismatches. Invitations expire after five minutes. To link an existing Direct device, explicitly select it during relay approval. Revoke linked devices together from Connect.
6. Open a shared chat over cellular. Restart the service and verify both endpoints reconnect. Trust the deployed website and its operators as they deliver client JavaScript. The relay sees routing metadata and temporary offers. Chat payloads are encrypted between endpoints. It keeps no durable chat history or offline queue. No database, persistent volume, VPN or inbound home port is needed.
7. Return to the same HTTPS origin in the same browser profile. Use Settings to disconnect and My computers to select another machine. To remove authorization, revoke it on the desktop. Forgetting a shortcut alone does not revoke access. Home screen apps may have separate site storage. Pair again if needed.

### Direct Wi-Fi with automatic certificates on Windows

1. In **Connect → Direct Wi-Fi**, choose **Find Wi-Fi and Ethernet addresses**. Select the private address you want to use. Reserve that address on your network to avoid re-enrollment.
2. Enable **Generate and renew the Wi-Fi certificate** and start the server. ce-ade creates a local issuer per IP and app profile in Windows Credential Manager. It creates a fresh 90-day server certificate at startup and renews it after 60 days of continuous operation. The server key stays in memory.
3. Choose **Show public certificate**. Transfer only the public `.cer` file to your phone through a trusted channel. Compare its SHA-256 fingerprint with the one shown in Connect before trusting it. Installing a root affects system trust. Only approve a desktop you control. Never send a private key.
4. On iOS install the profile, then enable full trust in Settings → General → About → Certificate Trust Settings. On Android use the CA certificate installation option under security settings. Follow your administrator’s policy on managed devices. If custom authorities are unavailable, use Relay or an existing trusted HTTPS proxy.
5. **Check connection** verifies the desktop against the generated root. Open the address on the phone to verify phone trust, then scan the QR or enter the code. Keep the listener limited to a private network.
6. A new address, reset profile, lost issuer or replacement of the five-year root requires checking a new fingerprint and updating phone trust. Remove the previous CA from the phone when retiring an address or computer. Revoking a phone in Connect ends its app access. It does not change the phone’s system trust settings.

### Direct Wi-Fi with your own local certificate

1. Use **Find Wi-Fi and Ethernet addresses**, choose the private IP and a port, and reserve that address on your router if possible.
2. Obtain a TLS server certificate from your trusted local certificate authority with the selected **IP address** in its subject alternative names. Place the leaf-first PEM chain in `connect.crt` and its matching unencrypted PEM private key in `connect.key` in the displayed app-local folder. Restrict key access to your OS account. Never transfer the private key to your phone or commit it. Restart the listener after renewal.
3. Trust the issuing CA on both devices. For an organization-managed phone use its managed trust profile. On iOS, a manually installed CA can require enabling full trust under Settings → General → About → Certificate Trust Settings. Verify the CA independently before trusting it. Avoid bypassing browser certificate warnings.
4. Start the server, check HTTPS and pair. If unreachable, check the private-network firewall rule, client isolation, IP and certificate validity. No relay or internet is needed for the LAN transport. Cloud AI providers can still require internet access.
5. If the address changes, stop the old listener, revoke old Direct devices before changing origin, provision a matching certificate and pair at the new address. For an existing trusted reverse proxy, leave the interface on the loopback option.

## Direct Connect through a proxy

Open Connect in the desktop activity rail. This mode uses the mobile UI bundled into ce-ade. It works independently of the hosted service, Node and a database. The computer must stay awake with ce-ade running.

1. Choose a dedicated trusted HTTPS hostname. Point its reverse proxy at `http://127.0.0.1:7451` on the desktop, or use the port selected in Connect. Preserve the original Host, Origin and cookies, forward WebSocket upgrades at `/socket`, allow idle connections for at least 60 seconds and disable caching. The proxy terminates TLS and must be trusted. Never expose the loopback port directly.
2. For private remote use, connect both devices to the same tailnet and use Tailscale Serve on the desktop, for example `tailscale serve --bg http://127.0.0.1:7451`. Use the resulting HTTPS origin in Connect. Keep the phone VPN connected on cellular. A local-only proxy requires the phone to be on that network. A publicly accessible HTTPS proxy needs independent access controls and rate limits.
3. Start the server in Connect. Visit the HTTPS address on the phone to verify routing and certificate trust. If the page loads but the connection fails, check WebSocket forwarding and the preserved Host header.
4. Choose Pair a phone. Scan with the phone camera or open the address and enter the six digits. Request access, compare the short identifier on both screens and approve the device on the desktop. Invitations expire in five minutes. Generating another invalidates the previous one.
5. Apply sharing permissions. All approved devices share this grant. Close the panel to keep serving or stop the server to disconnect everyone. After restarting ce-ade, start the server again at the same HTTPS origin. Use the same browser profile to reconnect. Clearing cookies or revoking a phone requires another pairing.

Device verifiers and network preferences are local to this app profile in `connect-v1.json`. The phone uses a secure, HTTP-only cookie. Revoke all devices before changing the server origin. Treat the QR and copied link as private.

Developers need the existing frontend build dependencies and Companion dependencies to compile the embedded interface. The native build uses `frontend/build-direct.mjs` to bundle the direct entry separately from Next.js.

## Checking a checkout

Run `pnpm type-check` in `companion` to regenerate Next.js route types before checking TypeScript. Stop your own Companion development server first if it is holding the development type cache. The desktop development server is separate.

## Optional hosted mode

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
