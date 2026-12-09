# nepTransfer

**Share files straight from your own phone or computer.** No accounts, no cloud storage, no upload limits set by someone else.
Runs on an Android phone (Termux), Linux, macOS and Windows.

<p align="center">
  <img src="docs/demo.gif" alt="nepTransfer demo" width="320">
</p>

▶ **Demo video:** [docs/demo.mp4](docs/demo.mp4) (a 20-second walkthrough of the screens)
▶ **Android setup guide:** [docs/android-setup.mp4](docs/android-setup.mp4) (90 seconds, step by step, for new users)

License: **GNU GPL v3** · Node.js 18+ · one dependency (`ws`)

---

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Run it yourself](#run-it-yourself)
  - [Android (Termux)](#android-termux)
  - [Linux / macOS](#linux--macos)
  - [Windows](#windows)
- [Everyday use](#everyday-use)
- [Android app](#android-app)
  - [Android setup video](#android-setup-video)
- [Command reference](#command-reference)
- [Configuration](#configuration)
- [Security and privacy](#security-and-privacy)
- [Direct send and TURN](#direct-send-webrtc-and-turn)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

---

## Features

**Hosted sharing (your device is the server)**
- Share files or whole folders with one link. Links keep working while the server runs, and nobody needs to keep a page open.
- **Optional password** per link, stored as a scrypt hash, with brute-force limits.
- **Expiry**: 1 hour, 1 day, 7 days, 30 days, or never.
- **Download limits** such as 1, 3, 10 or 50 downloads.
- **Download all as .zip**, built on the fly. Nothing extra is written to disk, and ZIP64 is used for archives over 4 GB.
- **Preview** images, video, audio, PDF and text in the browser before downloading.
- **QR code** for every link.
- **Resumable downloads** (HTTP Range).
- **Live stats**: who is downloading right now (partial IP and country), speed, progress and history.
- **End-to-end encryption** (optional): AES-256-GCM in the browser. The key lives only in the link (`#k=…`), so your server and the tunnel only see ciphertext.
- Share files **in place** from the terminal without copying them.
- **Text links**: share a note, address or snippet instead of a file. The receiver sees it with **Copy text** and **Save as .txt**. Password, expiry, view limits and encryption all work.
- **Photo privacy**: GPS location, camera model, dates and comments are removed from JPEG, PNG and WebP photos before sharing. This is on by default. Image data isn't re-encoded, rotation and colour profiles are kept, and your originals are never changed.
- **SHA-256 checksums** on the download page (tap to copy) and the Host page, so people can check a file arrived intact.
- **Notifications** when someone finishes a download or sends you a file. This uses Termux:API on Android, notify-send on Linux, and the built-in notifications on macOS and Windows.

**Inbox (receive files)**
- Create a **receive link**. Anyone with it can send files to your device from a browser, with an optional password, open time and size limit per file.
- Uploads are sent in pieces, so large files get through the tunnel. Each file waits in a holding area until you **Accept** it (saved to your **Download** folder and shown in Files/Gallery right away) or **Reject** it (deleted). You can look at a file first.

**Direct send (browser to browser)**
- WebRTC DataChannels with STUN/TURN settings.
- Chunked binary transfer with backpressure and SHA-256 verification.
- Pause, resume and cancel. Shows whether the route is direct P2P or relayed.

**Everywhere**
- **Public HTTPS link in one command** through a Cloudflare Quick Tunnel: no account, no domain, no port forwarding.
- Installable as an app (PWA). Dark and light theme.
- Tiny and dependency-light: plain Node.js and vanilla JS, no build step.

## Screenshots

| Dashboard | Host files | Download page |
|:---:|:---:|:---:|
| ![Dashboard](docs/screenshots/dashboard.jpg) | ![Host](docs/screenshots/host.jpg) | ![Share page](docs/screenshots/share.jpg) |
| **Preview** | **QR code** | **Password** |
| ![Preview](docs/screenshots/preview.jpg) | ![QR](docs/screenshots/qr.jpg) | ![Password](docs/screenshots/password.jpg) |

## How it works

```
  your device                         internet                       receiver
┌──────────────────────┐   outbound   ┌────────────────────┐   https  ┌──────────┐
│ nepTransfer server   │──────────────▶│ Cloudflare Quick   │◀─────────│ browser  │
│ (Node.js, port 3000) │   tunnel      │ Tunnel *.trycloud… │          │ /s/<id>  │
│  files on disk       │              └────────────────────┘          └──────────┘
└──────────────────────┘
```

- **Hosted mode:** the server on your device streams files to whoever opens a link. The tunnel gives your device a public `https://` address without opening any ports on your router.
- **Direct mode:** the server only introduces the two browsers to each other (signalling over WebSocket). The file bytes then flow browser to browser over WebRTC.

## Run it yourself

You need **Node.js 18 or newer** and **git** (or download the ZIP from GitHub).
The public link uses [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/). On Linux, macOS and Windows, nepTransfer downloads it automatically the first time; on Termux, install it with `pkg`.

### Android (Termux)

> Prefer to watch? There's a [90-second setup video](#android-setup-video) at the end of the Android app section.

1. Install **Termux** from [F-Droid](https://f-droid.org/packages/com.termux/). The Play Store version is outdated.
2. Open Termux and run:
   ```bash
   pkg update -y
   pkg install -y nodejs git cloudflared termux-api   # termux-api: optional, for notifications
   termux-setup-storage            # allow access to your files (tap Allow)
   git clone https://github.com/bdxoul/nepTransfer.git
   cd nepTransfer
   npm install --omit=dev
   node nep.js start
   ```
3. Copy the `Public URL` it prints. Then open **http://localhost:3000/host** in your phone's browser.
4. Keep Termux running in the background. To stop: `node nep.js stop`.

Tips for Android:
- Turn off battery optimisation for Termux (Settings → Apps → Termux → Battery → Unrestricted), so Android doesn't kill it.
- `node nep.js start` takes a wake lock automatically, and `stop` releases it.
- Your phone's files are under `~/storage/` (for example `~/storage/downloads`, `~/storage/dcim`).
- For download and inbox notifications, also install the **Termux:API** app from [F-Droid](https://f-droid.org/packages/com.termux.api/), then run `node nep.js notify test`.

### Linux / macOS

```bash
# Node 18+: https://nodejs.org or your package manager (apt install nodejs / brew install node)
git clone https://github.com/bdxoul/nepTransfer.git
cd nepTransfer
npm install --omit=dev
node nep.js start
```
Then open **http://localhost:3000/host**.

### Windows

1. Install Node.js LTS from <https://nodejs.org> and Git from <https://git-scm.com>.
2. In PowerShell or Command Prompt:
   ```powershell
   git clone https://github.com/bdxoul/nepTransfer.git
   cd nepTransfer
   npm install --omit=dev
   node nep.js start
   ```
3. Open **http://localhost:3000/host**. If Windows Firewall asks, allowing private networks is enough, because the tunnel only makes outbound connections.

### Local network only (no internet link)

```bash
node nep.js start --local
```
Then type your device's LAN address, for example `http://192.168.1.20:3000`, into the **Public address** box on the Host page (or start with `NEP_PUBLIC_URL=http://192.168.1.20:3000 node nep.js start --local`). Links then work for devices on the same Wi-Fi. The Host page itself must still be opened as `localhost` on the host device.

## Everyday use

1. **Start:** `node nep.js start`. Wait for `Public URL https://….trycloudflare.com`. A brand-new address can take about a minute before it works everywhere.
2. **Share:** open `http://localhost:3000/host` on the same device. Pick files or a folder, optionally set a password, expiry, download limit or encryption, then tap **Create link**. Use **Copy**, **Share** or **QR** to send it.
3. **Receivers** open the link, preview files, and download single files or everything as a zip. They don't need an account or an app.
4. **Watch:** the Host page shows live downloads and a history for each link.
5. **Stop sharing** a link with its button, or stop everything with `node nep.js stop`.

The public address changes every time you start the tunnel; shares are kept, and their links switch to the new address automatically.

## Android app

`android/` contains a small companion app (no Gradle, plain Java). It uses the nepTransfer server you installed in Termux:

- In any app (Gallery, Files, …), tap **Share → nepTransfer link**, or open the app and tap **Pick files**.
- Optionally set a title, password, expiry and download limit, then tap **Create link**.
- The app copies the files to `Download/nepTransfer/`, has Termux start the server and public tunnel **automatically** if they aren't running, and shows the link already copied, with Copy, Share and Open buttons.
- If Termux isn't installed, it links you to Termux on F-Droid.
- **Updates itself**: it checks GitHub Releases every 12 hours (or via **Check for updates**), then downloads and installs the new APK after you confirm.
- **Share text**: type or paste in the app, or share text from any app to nepTransfer, and you get a text link.
- **Remove photo location & camera info** (on by default) before photos are shared.
- **Inbox**: tap **Create receive link** to let others send you files. Waiting files appear in the app with **View**, **Accept** and **Reject**.
- It also has Start, Stop and status buttons, a shortcut to the Host page, a shortcut to Termux's battery settings, and a link to Termux:API for notifications.

Setup (once):
1. Install Termux and nepTransfer as shown in [Android (Termux)](#android-termux).
2. In Termux, run `mkdir -p ~/.termux && echo 'allow-external-apps = true' >> ~/.termux/termux.properties && termux-reload-settings`.
3. Install the APK from the [Releases](https://github.com/bdxoul/nepTransfer/releases) page and allow it to "run commands in Termux" when asked.
4. Set Termux's battery use to **Unrestricted**. On some phones (vivo, Xiaomi, Oppo and others), also allow auto-start and background activity. Otherwise Android closes Termux in the background and your links stop working.

Build it yourself without Android Studio: you need `javac`, `aapt2`, `d8`, `apksigner` and `android.jar` (API 36). Compile `android/java`, link `android/AndroidManifest.xml` and `android/res` with aapt2, dex with d8, then sign.

### Android setup video

A 90-second walkthrough for a brand-new user: install Termux, install the app, and share your first file.

<p align="center">
  <a href="docs/android-setup.mp4"><img src="docs/android-setup-poster.jpg" alt="Android setup video" width="300"></a>
</p>

▶ **[Watch the setup video (90 s, no sound, captioned)](docs/android-setup.mp4)**

The six steps it covers:

| Step | What you do |
|---|---|
| 1 | Install **Termux** from [F-Droid](https://f-droid.org/packages/com.termux/) (not the Play Store) |
| 2 | Install **nepTransfer.apk** from the [Releases](https://github.com/bdxoul/nepTransfer/releases) page |
| 3 | Open the app once and allow it to run commands in Termux |
| 4 | Tap **Start** and wait for the `https://….trycloudflare.com` address |
| 5 | Pick files (or **Share → nepTransfer link** from any app), set a password or expiry, tap **Create link** |
| 6 | Copy, share or show the QR code; the other person taps it and downloads |

Then set Termux's battery use to **Unrestricted**, so Android doesn't close the server in the background.


## Command reference

| Command | What it does |
|---|---|
| `node nep.js start [--port 3000] [--local]` | Starts the server and a public tunnel in the background and prints the URL |
| `node nep.js stop` | Stops the server and the tunnel |
| `node nep.js status` | Shows whether they're running and the current public URL |
| `node nep.js share <file\|folder>... [options]` | Shares files in place (no copy) and prints the link |
| `node nep.js list` | Lists links, downloads, expiry and tokens |
| `node nep.js remove <token\|all>` | Stops sharing. Shares created on the command line keep their original files; copies made by uploads are deleted |
| `node nep.js url` | Prints the current public URL |
| `node nep.js share --text "hello"` | Shares a piece of text (`--text -` reads it from stdin) |
| `--keep-meta` (with `share`) | Shares photos as they are, without removing location and camera info |
| `node nep.js receive [--expire 1d] [--max-size 1g] [--password pw] [--name label]` | Creates a receive (upload) link |
| `node nep.js inbox` | Lists receive links and the files waiting in them |
| `node nep.js accept <id\|all>` / `reject <id\|all>` | Keeps (moves to the Received folder) or deletes waiting files |
| `node nep.js notify on\|off\|test` | Turns notifications on or off, or sends a test one |

`share` options: `--expire 30m|2h|7d|1w`, `--max <n>`, `--password <pw>`, `--name "<title>"`.

Shortcut: add `alias nep="node ~/nepTransfer/nep.js"` to `~/.bashrc`, then use `nep start`, `nep share file.mp4`, and so on.
`npm start` and `npm stop` also work.

## Configuration

| Environment variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port (or use `--port`) |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `NEP_PUBLIC_URL` | (from the tunnel) | Force the public base URL used in links, e.g. behind your own reverse proxy |
| `NEP_DATA_DIR` | `./shares` | Where uploaded files and `shares.json` are stored |
| `NEP_STATE_DIR` | `./.nep` | PID files, logs (`server.log`, `tunnel.log`) and the current URL |
| `NEP_RECEIVED_DIR` | `~/storage/downloads` (the phone's Download folder) on Termux, `~/Downloads` elsewhere | Where accepted inbox files go |
| `NEP_NOTIFY_CMD` | (auto) | Your own notification command; it gets `NEP_TITLE` and `NEP_BODY` |
| `NEP_NO_NOTIFY` | (unset) | Set to turn notifications off completely |

## Security and privacy

- **Links** contain a 128-bit random token. Anyone who has a link can open it, so treat links like keys.
- **Managing shares** (adding, listing, deleting, stats) only works from the host device itself: the request must come from loopback and not through the tunnel or a proxy. People on the internet can only download.
- **Passwords** are scrypt-hashed. A correct password sets an HttpOnly, SameSite cookie for 24 hours. Each IP and link gets 8 tries per 10 minutes.
- **Encryption:** in hosted mode without E2E, file data passes through Cloudflare's tunnel over TLS. Turn on **End-to-end encrypt** for private files: encryption happens in your browser, and the key never reaches any server.
- **Inbox:** files people send you stay in a holding area (`shares/inbox/`) until you accept them. Each upload needs a secret key, can't go over its announced size, and is refused when free space runs low. Viewing a waiting file never runs it: it's shown as plain data under a sandbox.
- **Photo metadata:** stripping covers JPEG, PNG and WebP. HEIC photos and videos keep their metadata, so convert them or turn on encryption if that matters.
- **Safety:** received files are never executed. Downloads are sent as `application/octet-stream` with `nosniff`, and previews run under a sandboxing Content-Security-Policy.
- **Anonymity:** Quick Tunnel addresses are random, need no account and change on every start. A permanent named tunnel needs a Cloudflare account and a domain, which can be traced back to you. That's why it isn't the default.
- Downloaders appear in your stats only as a partial IP (`203.0.x.x`) plus country.

## Direct send (WebRTC) and TURN

Open `http://localhost:3000`, go to **Send**, pick files and share the link. Both browsers must stay open.
On most Wi-Fi networks a direct connection works using STUN. Behind strict NAT (common on mobile data and corporate networks), you need a **TURN relay**. Run your own, for example [coturn](https://github.com/coturn/coturn) on a small VPS, and enter it under **Settings → Connection**. No TURN credentials are built in, and free public TURN servers are not reliable.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Address not found" right after start | Wait about a minute: the new tunnel address is still spreading through DNS |
| Error 1033 / tunnel error | `cloudflared` stopped. Run `node nep.js stop` then `node nep.js start` |
| `Cannot find module …` | Run the commands from inside the `nepTransfer` folder (`cd ~/nepTransfer`); folder names are case-sensitive |
| `cloudflared is missing` on Termux | `pkg install cloudflared` |
| Host page says "only works on the host device" | Open it as `http://localhost:3000/host` on the device running the server |
| Port already in use | `node nep.js start --port 8080` |
| Downloads stop when the phone sleeps | Turn off battery optimisation for Termux and keep it running |
| Encrypted download is slow or uses lots of memory | Firefox and Safari can't stream to disk; Chrome-based browsers can |
| Logs | `.nep/server.log` and `.nep/tunnel.log` |

## Development

```bash
npm install
npm test                 # node --test, 20 tests
node server/server.js    # run in the foreground
```

```
nep.js                 CLI: start/stop/status/share/list/remove
server/server.js       HTTP server, static files, routing
server/hosted.js       hosted shares: links, passwords, limits, expiry, stats
server/zip.js          streaming ZIP/ZIP64 writer
server/signaling.js    WebSocket signalling for direct send
public/                dashboard (index.html), host.html, share.html, css, js
public/js/nepcrypto.js browser end-to-end encryption format
public/js/vendor/      qrcode-generator (MIT, Kazuhiko Arase)
test/                  test suites
docs/                  screenshots and demo
```

## Contributing

Issues and pull requests are welcome. Please keep the project lightweight: vanilla JS, no frameworks or build step. Run `npm test` before you submit, and describe how you tested on a real device.

## License

nepTransfer is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License v3.0 or later**. See [LICENSE](LICENSE).

It is distributed in the hope that it will be useful, but **without any warranty**. Bundled third-party code: `qrcode-generator` © Kazuhiko Arase, MIT License.
