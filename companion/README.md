# Companion

Companion is a client-side mobile app. Publish the static export on its own trusted HTTPS origin. The [relay](../relay/README.md) runs separately and cannot supply the application or its updates.

## Deploy the static site

1. Choose a trusted site such as `https://phone.example.org` and a different relay such as `https://relay.example.org`. Reserve the site and its release credentials for Companion. Use a fresh origin when migrating from a combined service.
2. Deploy the [relay](../relay/README.md) with `COMPANION_ORIGIN` set to the site address. Add the Host's public computer ID to the relay allowlist.
3. Configure [the static site template](.do/app.yaml) with your repository, branch and `NEXT_PUBLIC_RELAY_ORIGIN`. This public build variable is the relay's exact HTTPS origin without a trailing slash. Rebuild to change it. Keep credentials out of the static build.
4. In `companion` use Node.js 24 and run `pnpm install --frozen-lockfile` and `pnpm build`. Publish only `out/` at the site root. No Node process is required at runtime. Serve HTML, `build.json` and `sw.js` with revalidation, and allow long caching for hashed assets. The build injects a hash-pinned `Content-Security-Policy` and `no-referrer` meta tag into each HTML page; add `frame-ancestors 'none'` and `X-Content-Type-Options: nosniff` at the CDN when custom headers are available.
5. In **Connect** save the relay address and the separate **Companion site**. A QR link opens the trusted site with the computer identity and a one-time secret in the fragment. A blank site leaves numeric pairing available. The phone only connects to the relay selected at build time.

The phone stores a non-extractable P-256 device key in IndexedDB. It uses a native non-extractable ML-DSA-65 signing key when available. Otherwise it encrypts a signing seed with a non-extractable AES key and uses the seed in memory to sign. Every connection requires hybrid P-256 and ML-KEM-768 key exchange. The static app cannot guarantee Secure Enclave or Android Keystore backing. Keep the site and its release pipeline trusted. Clearing its storage requires pairing again.

## Use the phone app

1. On the computer choose **Connect → Pair a device**.
2. Scan the QR code with the phone's camera, open the link and confirm. Or open the Companion site, scan the code there or type its nine digits. After typing, compare the eight characters on both screens and choose **Allow** on the computer, then **Codes match** on the phone.
3. Add the page to the Home Screen to use it like an app.

On an iPhone, add the Companion site to the Home Screen first, open it from there and scan the code inside the app. The Home Screen app has its own storage, so it does not know a pairing that you made in Safari.

| Tab | What it shows |
| --- | --- |
| **Desktops** | Connection status and controls to add, disconnect or forget computers |
| **Projects** | The projects and chats of the selected computers |
| **Needs Attention** | Pending requests, failures and unread completions |
| **Files** | Files, changes and runs in each workspace |
| **Settings** | Version, notifications and appearance |

Use the desktop dropdown in **Projects** or **Needs Attention** to switch computers. With multiple computers paired, choose **All Computers** to connect to all of them and see their projects and attention items together. Both tabs use the same selection. Offline computers don’t block the others. Select one computer to use its files or change its notification settings.

What you can do depends on the access that the computer gave this phone. **Forget** only removes the computer from the phone. To take the access away, choose **Remove access** on the computer.

Chats and files stay on the computer, which has to be awake with remote access on. Text of files that you have not saved stays on the phone as plain text until you save or forget the computer. Messages that you have not sent are cleared when the page reloads, and nothing is sent later by itself. If the outcome of a change is unknown, the app says so and offers **Check again**.

### Updating the installed app

The template disables automatic deployments. Publish reviewed builds atomically. The app reads the build ID and release version from the static site's `/build.json`.

Companion checks when opened, brought back into focus or reconnected, and every five minutes while visible. An idle session can reload automatically. If an update is waiting, save any drafts before choosing **Reload**. Use **Settings → App → Check for updates** to check again after dismissing the banner. A rebuild can have the same release version and a new build ID.

### Chat notifications

Open the computer in Companion and turn on **Settings → Notifications**. Each phone does this for each computer. On an iPhone it only works from the Home Screen app.

You get an alert when a chat finishes, fails or needs you, also while the app is closed. It opens that chat. Alerts end when you turn them off, or when the computer removes the phone's access.

An alert has the type of event and the ID of the chat, no text and no project name. The computer encrypts it, and the relay hands it to the push service of the browser. The relay needs outbound HTTPS for that and no extra keys.

On devices with app icon badges, the badge shows the number in **Needs Attention** as of the last time the app was open. Each chat counts once. Running a task alone doesn’t count.

Companion treats chats already finished at the first sync with each computer as read. New completions, including ones that happen while you’re away, count until you open the chat in Companion. Read status is local to this device.

### Update from an earlier version

Save drafts, retire the combined service and update every desktop and daemon. Install Companion from the new trusted address. Pair every device again and enable notifications again. V5 creates a fresh phone identity and clears old phone connection lists. Replace the Host IDs in the relay allowlist before pairing.

## Develop

```sh
pnpm install
pnpm dev          # http://127.0.0.1:3000, with sample data on /demo
```

Run the [local relay](../relay/README.md#local-development) separately at `http://127.0.0.1:3001`. Debug builds allow loopback HTTP.

| Command | What it checks |
| --- | --- |
| `pnpm type-check` | Generates the route types, then runs TypeScript. Stop your own `pnpm dev` first. |
| `pnpm test` | Unit and integration tests |
| `pnpm e2e` | The demo, and a phone page that pairs with a real daemon through this relay. Needs the ce-ade debug build and free ports 3000 and 3001. |
| `pnpm build` | The production build |

`src/lib/relay.ts` handles the phone side of the encrypted connection. The desktop side lives in `desktop/src-tauri/src/connect`. **Connect Tests** exercises both with real daemons and the standalone relay.

Before you rely on unattended access, follow the [checks with real devices](workspace-checks.md).
