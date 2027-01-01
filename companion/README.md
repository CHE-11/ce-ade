# Companion and relay

This folder is one Node.js web service with two jobs:

- **The relay** connects computers and phones that run ce-ade. It passes on messages that only the two paired devices can read.
- **Companion** is the phone app, a website that the same service delivers.

It needs no database, volume or VPN, and no computer opens a port. For the whole process from the relay to the first chat, see [Remote access](../README.md#remote-access).

## Deploy the relay

You need one always-running instance, because the open connections are held in its memory.

1. **Make a relay key.** Use a random secret of at least 32 characters, for example:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

2. **Deploy the service** on its own HTTPS address. On DigitalOcean App Platform create one web service from your repository. [.do/app.yaml](.do/app.yaml) is a template for `CHE-11/ce-ade` on `main`. Change both for a fork. The settings are:

   | Setting | Value |
   | --- | --- |
   | Source directory | `companion` |
   | Node.js | 24 |
   | Build command | `pnpm install --frozen-lockfile && pnpm build` |
   | Run command | `pnpm start` |
   | HTTP port | 3000, or set `PORT` |
   | Health check | `/healthz` |
   | Instances | 1 |

3. **Set the key** as the encrypted runtime variable `COMPANION_ENROLLMENT_KEY` and deploy.
4. **Check it.** `https://YOUR-RELAY/healthz` returns `ok`.
5. **Connect a computer.** Enter the address in **Connect**, turn on remote access and enter the relay key. The status changes to **Ready**.

On your own server, put a proxy with HTTPS in front of the port and block direct access to it. Forward WebSocket upgrades for `/api/v3/relay` and allow connections to be idle for at least 60 seconds.

### Which computers may register

Only a computer that others control has to register. Phones and controlling computers never do. There are two ways, and you can use both:

| Variable | Use |
| --- | --- |
| `COMPANION_ENROLLMENT_KEY` | Whoever has the key can register a computer. ce-ade asks for it once and keeps a proof for that computer, not the key. |
| `COMPANION_DESKTOP_IDS` | A comma-separated list of computer IDs that may register without the key. Get the ID with **Copy computer ID** in **Connect** or `ce-ade daemon id`. |

Without either variable, no computer can register. To register a computer for someone without giving them the key, add their ID to the list.

To withdraw a registration, remove the ID and restart the service. A new key ends the registrations of all computers that used the old one. Each of them asks for the new key.

Registration lets a computer use the relay. It gives nobody access to that computer. Access comes from pairing, which the computer itself decides.

### What the relay can see

The relay sees computer IDs, connection times, message sizes and, while a code is valid, the pairing offer. Chats, files, names of projects and access levels are encrypted between the devices. It stores nothing.

The relay also delivers the phone app. Whoever runs it can change that code, so use a relay that you trust.

## Use the phone app

1. On the computer choose **Connect → Pair a device**.
2. Scan the QR code with the phone's camera, open the link and confirm. Or open the relay address, scan the code there or type its nine digits. After typing, compare the eight characters on both screens and choose **Allow** on the computer.
3. Add the page to the Home Screen to use it like an app.

On an iPhone, add the relay address to the Home Screen first, open it from there and scan the code inside the app. The Home Screen app has its own storage, so it does not know a pairing that you made in Safari.

| Tab | What it shows |
| --- | --- |
| **Desktops** | Paired computers. Select one, disconnect it or forget it. |
| **Projects** | The projects and chats of the selected computers |
| **Needs Attention** | Chats that wait for an approval or an answer |
| **Files** | Files, changes and runs in each workspace |
| **Settings** | Version, notifications and appearance |

What you can do depends on the access that the computer gave this phone. **Forget** only removes the computer from the phone. To take the access away, choose **Remove access** on the computer.

Chats and files stay on the computer, which has to be awake with remote access on. Text of files that you have not saved stays on the phone as plain text. Messages that you have not sent are cleared when the page reloads, and nothing is sent later by itself. If the outcome of a change is unknown, the app says so and offers **Check again**.

### Updating the installed app

The App Platform template enables automatic deployments from `main`. For an existing service, check its live branch and deployment settings separately. Preserve its runtime desktop IDs and secrets. A production deployment returns its build ID and release version in the `X-Companion-Build` and `X-Companion-Version` headers on `/healthz`.

Companion checks when opened, brought back into focus or reconnected, and every five minutes while visible. An idle session can reload automatically. If an update is waiting, save any drafts before choosing **Reload**. Use **Settings → App → Check for updates** to check again after dismissing the banner. A rebuild can have the same release version and a new build ID.

### Chat notifications

Open the computer in Companion and turn on **Settings → Notifications**. Each phone does this for each computer. On an iPhone it only works from the Home Screen app.

You get an alert when a chat finishes, fails or needs you, also while the app is closed. It opens that chat. Alerts end when you turn them off, or when the computer removes the phone's access.

An alert has the type of event and the ID of the chat, no text and no project name. The computer encrypts it, and the relay hands it to the push service of the browser. The relay needs outbound HTTPS for that and no extra keys.

On devices with app icon badges, the badge shows the number in **Needs Attention** as of the last time the app was open.

### Update from an earlier version

Deploy this version, update ce-ade on the computers and pair each phone again. Tokens, shared keys, `COMPANION_DEVICES` and `pnpm enroll` are no longer used, and `/api/v2/relay` is gone. `COMPANION_DESKTOP_IDS` keeps working for computers that already used the hosted workspaces.

## Develop

```sh
pnpm install
pnpm dev          # http://127.0.0.1:3000, with sample data on /demo
```

A page on `127.0.0.1` may use the relay on the same address without HTTPS. To register a debug build of ce-ade, start the service with `COMPANION_ENROLLMENT_KEY` set.

| Command | What it checks |
| --- | --- |
| `pnpm type-check` | Generates the route types, then runs TypeScript. Stop your own `pnpm dev` first. |
| `pnpm test` | Unit and integration tests |
| `pnpm e2e` | The demo, and a phone page that pairs with a real daemon through this relay. Needs the ce-ade debug build and a free port 3000. |
| `pnpm build` | The production build |

`server/pairing.mjs` is the relay, `server/enroll.mjs` checks registrations, and `src/lib/relay.ts` is the phone's side of the encryption. The other side is in `src-tauri/src/connect`. In the repository root, `node --test scripts/connect.test.mjs` runs the relay with real daemons. Run it and `pnpm e2e` after an update of Next.js, because the relay uses its WebSocket implementation.

Before you rely on unattended access, follow the [checks with real devices](workspace-checks.md).
